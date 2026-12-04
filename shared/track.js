// The race tracks. Shared by the server (bots, items) and the browser
// (rendering, physics).
//
// Coordinates: x = east, z = south, y = up. Forward along the track is the
// direction of increasing sample index.
import { SURFACES } from './config.js';

const SPACING = 0.8; // distance between track samples

// ---------------------------------------------------------------------------
// Whispering Pines: forest, lake, high trestle bridge, rock tunnel
// [x, z, y] control points of the main loop (Catmull-Rom, closed)
const PINES_POINTS = [
  [-170, 225, 0],     // 0  start straight
  [-60, 232, 0],      // 1
  [40, 226, 0],       // 2
  [105, 200, 0],      // 3  fast left
  [146, 158, 0],      // 4
  [130, 110, 0.5],    // 5  S-bends
  [158, 66, 1],       // 6
  [210, 70, 2],       // 7
  [250, 38, 4],       // 8  climb starts
  [256, -12, 8],      // 9
  [235, -60, 12],     // 10 switchbacks
  [250, -108, 16],    // 11
  [218, -152, 19],    // 12 hairpin at the top
  [165, -142, 21],    // 13
  [118, -160, 22],    // 14 high trestle bridge over the river valley
  [62, -166, 22],     // 15
  [8, -158, 20],      // 16
  [-42, -172, 15],    // 17 tunnel through the ridge
  [-102, -166, 9],    // 18
  [-152, -144, 5],    // 19
  [-204, -158, 3],    // 20 S-bend down the hill
  [-252, -122, 1],    // 21
  [-268, -60, 0],     // 22 shortcut splits here
  [-318, 0, 0],       // 23 lakeside chicane
  [-298, 60, 0],      // 24
  [-322, 122, 0],     // 25
  [-282, 188, 0],     // 26 final hairpin
  [-222, 212, 0],     // 27
];

const PINES_INFO = {
  id: 'pines',
  name: 'Whispering Pines',
  desc: 'Forest and lake, a tall trestle bridge and a rock tunnel.',
  theme: 'forest',
  halfWidth: 7,      // half the road width (a 14 m two-lane road)
  verge: 4,          // grass between the road edge and the fence
  outer: 60,         // past the fences you can drive this far before the forest stops you
  startU: 0.55,
  tunnel: [16.85, 18.25], tunnelStyle: 'rock',
  bridge: [14.15, 16.05], bridgeStyle: 'trestle',
  zones: [],
  podium: { x: -40, z: 170 },
  shortcut: { fromU: 22.0, toU: 26.6, via: [[-250, 0, 0], [-240, 70, 0], [-238, 140, 0]], halfWidth: 4.5, limit: 6, surface: 'dirt' },
  ramps: [
    { u: 1.5, len: 10, h: 2.0, lat: [1, 7] },
    { u: 19.55, len: 10, h: 2.0, lat: [-7, -1] },
  ],
  boostPads: [
    { u: 2.55, lat: 0 },
    { u: 9.4, lat: -3 },
    { u: 14.9, lat: 0 },
    { u: 18.55, lat: 3 },
    { u: 27.2, lat: 0 },
  ],
  itemRows: [3.6, 8.7, 13.5, 19.0, 23.6],
  cabin: { x: -270, z: 62, rot: Math.PI / 2 },
  lake: { x: -40, z: 45, rx: 120, rz: 85 },
  // river: from the northern mountains, under the trestle bridge, into the lake
  river: [[95, -600], [88, -460], [80, -320], [70, -240], [62, -165], [52, -95], [30, -30], [10, 10]],
};

// ---------------------------------------------------------------------------
// Sawmill Ridge: snowy logging camp at sunset. Lumber yard, log flume,
// a shortcut straight through the sawmill, icy switchbacks, a narrow rope
// bridge over a gorge, a frozen lake, an avalanche shed and a downhill run.
const SAWMILL_POINTS = [
  [-160, 220, 0],     // 0  start in the lumber yard
  [-60, 226, 0],      // 1  log flume straight
  [60, 228, 0],       // 2
  [170, 222, 0],      // 3  sawmill corner (shortcut through the mill)
  [240, 190, 0.5],    // 4
  [262, 130, 2],      // 5
  [238, 84, 4],       // 6
  [272, 30, 8],       // 7  switchbacks up the snowy slope
  [308, -18, 12],     // 8
  [300, -54, 14],     // 9  hairpin 1
  [250, -64, 16],     // 10
  [196, -76, 18],     // 11
  [150, -92, 19],     // 12 hairpin 2 (two points keep it round)
  [140, -134, 20.5],  // 13
  [180, -156, 22],    // 14
  [220, -186, 25],    // 15
  [196, -230, 28],    // 16
  [130, -240, 29],    // 17 rope bridge over the gorge
  [60, -236, 29],     // 18
  [-10, -226, 28],    // 19
  [-75, -208, 25.2],  // 20 frozen lake
  [-140, -196, 25.2], // 21
  [-205, -196, 25.2], // 22
  [-262, -160, 24.5], // 23
  [-276, -100, 20],   // 24 avalanche shed
  [-280, -40, 14],    // 25
  [-265, 20, 9],      // 26 downhill run
  [-292, 80, 5],      // 27
  [-252, 128, 2],     // 28
  [-268, 178, 0.5],   // 29 log-pile chicane
  [-232, 206, 0],     // 30
];

const SAWMILL_INFO = {
  id: 'sawmill',
  name: 'Sawmill Ridge',
  desc: 'Snowy logging camp at sunset. Ice, switchbacks and a rope bridge.',
  theme: 'snow',
  halfWidth: 7,
  verge: 4,
  outer: 55,
  startU: 0.5,
  tunnel: [23.75, 25.35], tunnelStyle: 'shed',
  bridge: [17.3, 18.7], bridgeStyle: 'rope', bridgeHalf: 5.5,
  zones: [
    { from: 6.3, to: 16.6, surface: 'snow' },                  // packed snow on the switchbacks
    { from: 19.55, to: 22.8, surface: 'ice', noFence: true },  // across the frozen lake
  ],
  podium: { x: -60, z: 162 },
  shortcut: {
    fromU: 2.75, toU: 5.75,
    // points on one straight line so the road runs dead straight through the mill
    via: [[192, 186, 0], [197.5, 174.5, 0.2], [203, 163, 0.4], [208.5, 151.5, 0.6], [214, 140, 0.8]],
    mill: [[192, 186], [214, 140]],
    halfWidth: 4.5, limit: 6, surface: 'wood', style: 'mill',
  },
  ramps: [],
  boostPads: [
    { u: 1.3, lat: 0 },
    { u: 7.55, lat: -3 },
    { u: 19.2, lat: 0 },
    { u: 26.6, lat: 0 },
  ],
  itemRows: [2.2, 9.6, 15.5, 20.6, 27.6],
  lake: { x: -140, z: -202, rx: 112, rz: 62, frozen: true, y: 25 },
  pond: { x: 128, z: 160, rx: 36, rz: 22 },
  river: [[100, -620], [88, -420], [82, -238], [55, -120], [45, 0], [75, 100], [118, 152]],
  chicanePiles: [28.55, 29.45],
};

// ---------------------------------------------------------------------------
// Red Rock Canyon: desert at midday. Red mesas, a trestle bridge over a
// canyon creek, a tunnel through a mesa, sand dunes with jumps, a loose-sand
// shortcut and an oasis.
const CANYON_POINTS = [
  [-200, 200, 0],     // 0  start straight
  [-90, 212, 0],      // 1
  [20, 202, 0],       // 2
  [92, 166, 0],       // 3  fast right
  [112, 102, 1],      // 4
  [72, 52, 2],        // 5  S-bends
  [102, 2, 3],        // 6
  [172, -16, 5],      // 7  long sweeper
  [242, 12, 7],       // 8
  [288, -38, 9],      // 9  climbing hairpin
  [254, -90, 12],     // 10
  [192, -110, 15],    // 11 along the canyon rim
  [130, -150, 17],    // 12
  [70, -152, 17],     // 13 trestle bridge over the canyon creek
  [10, -146, 17],     // 14
  [-42, -170, 15],    // 15 tunnel through the mesa
  [-102, -182, 12],   // 16
  [-162, -150, 9],    // 17
  [-184, -95, 6],     // 18 hairpin down
  [-132, -60, 4],     // 19
  [-152, -5, 2],      // 20 dunes
  [-232, 20, 1],      // 21
  [-290, 62, 0],      // 22 shortcut splits off
  [-302, 132, 0],     // 23
  [-272, 186, 0],     // 24 final hairpin
  [-232, 206, 0],     // 25
];

const CANYON_INFO = {
  id: 'canyon',
  name: 'Red Rock Canyon',
  desc: 'Desert mesas, a canyon trestle, sand dunes with jumps and an oasis.',
  theme: 'desert',
  halfWidth: 7,
  verge: 4,
  outer: 60,
  startU: 0.55,
  tunnel: [15.2, 16.4], tunnelStyle: 'rock',
  bridge: [12.55, 14.35], bridgeStyle: 'trestle',
  zones: [
    { from: 19.4, to: 21.3, surface: 'dirt' },   // packed sand through the dunes
  ],
  podium: { x: -50, z: 158 },
  shortcut: { fromU: 21.6, toU: 24.5, via: [[-246, 95, 0], [-240, 158, 0]], halfWidth: 4.5, limit: 6, surface: 'dirt' },
  ramps: [
    { u: 6.4, len: 10, h: 2.0, lat: [1, 7] },
    { u: 20.3, len: 10, h: 2.2, lat: [-7, -1] },
  ],
  boostPads: [
    { u: 1.6, lat: 0 },
    { u: 7.3, lat: 3 },
    { u: 13.45, lat: 0 },
    { u: 18.6, lat: -3 },
    { u: 24.9, lat: 0 },
  ],
  itemRows: [2.8, 8.2, 11.6, 17.4, 22.6],
  cabin: { x: -352, z: 100, rot: Math.PI / 2 },
  lake: { x: -20, z: 86, rx: 58, rz: 38 },   // the oasis
  // the creek: down from the northern mesas, through the canyon, into the oasis
  river: [[52, -620], [46, -420], [42, -260], [40, -150], [30, -60], [4, 20], [-14, 60]],
};

export const TRACK_DEFS = {
  pines: { points: PINES_POINTS, info: PINES_INFO },
  sawmill: { points: SAWMILL_POINTS, info: SAWMILL_INFO },
  canyon: { points: CANYON_POINTS, info: CANYON_INFO },
};
export const TRACK_LIST = Object.values(TRACK_DEFS).map((d) => ({ id: d.info.id, name: d.info.name, desc: d.info.desc }));
export const DEFAULT_TRACK = 'pines';
export const TRACK_INFO = PINES_INFO; // kept for older code

function cr(a, b, c, d, t) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
}

function evalCurve(P, closed, u) {
  const n = P.length;
  let i = Math.floor(u);
  let t = u - i;
  if (!closed && i >= n - 1) { i = n - 2; t = 1; }
  const get = (k) => {
    if (closed) return P[((k % n) + n) % n];
    if (k < 0) { // extrapolate
      const a = P[0], b = P[1];
      return [2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]];
    }
    if (k > n - 1) {
      const a = P[n - 1], b = P[n - 2];
      return [2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]];
    }
    return P[k];
  };
  const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
  return [cr(p0[0], p1[0], p2[0], p3[0], t), cr(p0[1], p1[1], p2[1], p3[1], t), cr(p0[2], p1[2], p2[2], p3[2], t)];
}

// A path made of evenly spaced samples
export class Path {
  constructor(points, closed, spacing = SPACING) {
    this.closed = closed;
    const n = points.length;
    const uMax = closed ? n : n - 1;
    // dense sampling to measure length
    const step = 0.002;
    const dense = [];
    let prev = evalCurve(points, closed, 0);
    let acc = 0;
    dense.push({ u: 0, d: 0, p: prev });
    for (let u = step; u <= uMax + 1e-9; u += step) {
      const p = evalCurve(points, closed, Math.min(u, uMax));
      acc += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
      dense.push({ u: Math.min(u, uMax), d: acc, p });
      prev = p;
    }
    this.length = acc;
    const N = closed ? Math.round(acc / spacing) : Math.round(acc / spacing) + 1;
    this.N = N;
    this.spacing = closed ? acc / N : acc / (N - 1);
    this.px = new Float32Array(N); this.pz = new Float32Array(N); this.py = new Float32Array(N);
    this.tx = new Float32Array(N); this.tz = new Float32Array(N);
    this.rx = new Float32Array(N); this.rz = new Float32Array(N);
    this.u = new Float32Array(N);
    let j = 0;
    for (let k = 0; k < N; k++) {
      const d = k * this.spacing;
      while (j < dense.length - 2 && dense[j + 1].d < d) j++;
      const a = dense[j], b = dense[j + 1];
      const f = b.d > a.d ? (d - a.d) / (b.d - a.d) : 0;
      this.px[k] = a.p[0] + (b.p[0] - a.p[0]) * f;
      this.pz[k] = a.p[1] + (b.p[1] - a.p[1]) * f;
      this.py[k] = a.p[2] + (b.p[2] - a.p[2]) * f;
      this.u[k] = a.u + (b.u - a.u) * f;
    }
    for (let k = 0; k < N; k++) {
      let a = k - 1, b = k + 1;
      if (closed) { a = (a + N) % N; b = b % N; } else { a = Math.max(0, a); b = Math.min(N - 1, b); }
      let dx = this.px[b] - this.px[a], dz = this.pz[b] - this.pz[a];
      const l = Math.hypot(dx, dz) || 1;
      dx /= l; dz /= l;
      this.tx[k] = dx; this.tz[k] = dz;
      // right-hand vector (driver's right): (-tz, tx)
      this.rx[k] = -dz; this.rz[k] = dx;
    }
    // bounding box
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < N; k++) {
      minX = Math.min(minX, this.px[k]); maxX = Math.max(maxX, this.px[k]);
      minZ = Math.min(minZ, this.pz[k]); maxZ = Math.max(maxZ, this.pz[k]);
    }
    this.bbox = { minX, maxX, minZ, maxZ };
  }

  wrap(i) {
    if (this.closed) return ((i % this.N) + this.N) % this.N;
    return Math.max(0, Math.min(this.N - 1, i));
  }

  // Sample index closest to control-point parameter u
  indexAtU(u) {
    let best = 0, bd = Infinity;
    for (let k = 0; k < this.N; k++) {
      const d = Math.abs(this.u[k] - u);
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }

  globalNearest(x, z) {
    let best = 0, bd = Infinity;
    for (let k = 0; k < this.N; k += 4) {
      const dx = this.px[k] - x, dz = this.pz[k] - z;
      const d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = k; }
    }
    return this.localNearest(x, z, best, 6);
  }

  localNearest(x, z, hint, win = 30) {
    let best = hint, bd = Infinity;
    for (let o = -win; o <= win; o++) {
      const k = this.wrap(hint + o);
      const dx = this.px[k] - x, dz = this.pz[k] - z;
      const d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = k; }
    }
    return { i: best, d2: bd };
  }

  nearest(x, z, hint) {
    if (hint == null || hint < 0) return this.globalNearest(x, z);
    let r = this.localNearest(x, z, hint, 30);
    // If the best sample is at the edge of the search window, we probably
    // moved a lot (respawn, teleport): do a full search.
    if (r.d2 > 30 * 30) r = this.globalNearest(x, z);
    return r;
  }
}

export class Track {
  constructor(def) {
    const T = def.info;
    this.info = T;
    this.id = T.id;
    this.main = new Path(def.points, true);
    const M = this.main;
    this.N = M.N;
    this.length = M.length;
    this.startIdx = M.indexAtU(T.startU);

    // Per-sample edges on the main path:
    //   roadHalf = half width of the tarmac
    //   fence    = where the (breakable) wooden fence stands
    //   limit    = hard edge (tunnel walls, bridge rails, or deep forest)
    const HW = T.halfWidth;
    this.roadHalf = new Float32Array(M.N).fill(HW);
    this.fence = new Float32Array(M.N).fill(HW + T.verge);
    this.limit = new Float32Array(M.N).fill(T.outer);
    this.flag = new Uint8Array(M.N); // 1 = tunnel, 2 = bridge
    this.tunnelRange = [M.indexAtU(T.tunnel[0]), M.indexAtU(T.tunnel[1])];
    this.bridgeRange = [M.indexAtU(T.bridge[0]), M.indexAtU(T.bridge[1])];
    const bridgeHalf = T.bridgeHalf ?? HW;
    const spans = [
      { r: this.tunnelRange, flag: 1, half: HW },
      { r: this.bridgeRange, flag: 2, half: bridgeHalf },
    ];
    for (const s of spans) {
      const hard = s.half + 0.8;
      for (let k = s.r[0]; k <= s.r[1]; k++) { this.flag[k] = s.flag; this.limit[k] = this.fence[k] = hard; this.roadHalf[k] = s.half; }
    }
    // ease the walls (and a narrow bridge's road) in and out so the mouths are not a step
    for (const s of spans) {
      const hard = s.half + 0.8;
      for (let d = 1; d <= 45; d++) {
        const f = d / 45;
        for (const k of [M.wrap(s.r[0] - d), M.wrap(s.r[1] + d)]) {
          if (this.flag[k]) continue;
          this.limit[k] = Math.min(this.limit[k], hard + (T.outer - hard) * f * f);
          this.fence[k] = Math.min(this.fence[k], hard + (HW + T.verge - hard) * f);
          this.roadHalf[k] = Math.min(this.roadHalf[k], s.half + (HW - s.half) * Math.min(1, f * 1.4));
        }
      }
    }

    // Surface zones (snow, ice...) and how grippy each spot of road is
    this.zoneSurf = new Array(M.N).fill(null);
    this.grip = new Float32Array(M.N).fill(1);
    for (const z of T.zones || []) {
      const a = M.indexAtU(z.from), b = M.indexAtU(z.to);
      for (let k = a; k !== b; k = M.wrap(k + 1)) {
        if (this.flag[k]) continue;
        this.zoneSurf[k] = z.surface;
        this.grip[k] = SURFACES[z.surface]?.mu ?? 1;
        if (z.noFence) this.fence[k] = this.limit[k];
      }
    }

    // Shortcut path
    const sc = T.shortcut;
    this.scFrom = M.indexAtU(sc.fromU);
    this.scTo = M.indexAtU(sc.toU);
    const p0 = [M.px[this.scFrom], M.pz[this.scFrom], M.py[this.scFrom]];
    const p1 = [M.px[this.scTo], M.pz[this.scTo], M.py[this.scTo]];
    this.short = new Path([p0, ...sc.via, p1], false);
    this.scSpan = ((this.scTo - this.scFrom) + M.N) % M.N;

    // Ramps
    this.ramps = T.ramps.map((r) => {
      const s = M.indexAtU(r.u);
      return { start: s, n: Math.round(r.len / M.spacing), h: r.h, lat: r.lat };
    });
    // Boost pads (each 10 long, 9 wide)
    this.pads = T.boostPads.map((p) => ({ start: M.indexAtU(p.u), n: Math.round(10 / M.spacing), lat: p.lat, w: 3 }));

    // Item boxes
    this.boxes = [];
    for (const u of T.itemRows) {
      const k = M.indexAtU(u);
      for (const lat of [-5, -1.7, 1.7, 5]) {
        this.boxes.push({
          id: this.boxes.length,
          x: M.px[k] + M.rx[k] * lat,
          z: M.pz[k] + M.rz[k] * lat,
          y: M.py[k] + 1.3,
        });
      }
    }
  }

  // Progress index on the main loop for a position on the shortcut
  shortToMain(k) {
    const f = k / (this.short.N - 1);
    return this.main.wrap(this.scFrom + Math.round(f * this.scSpan));
  }

  // Ground query used by physics. `st` stores search hints between frames.
  // opts.fenceWalls: treat the fences as solid (server bots)
  // opts.heightFn(x, z): real terrain height for driving off the road
  query(x, z, st, opts = {}) {
    const M = this.main;
    const T = this.info;
    const m = M.nearest(x, z, st.hm);
    st.hm = m.i;
    const mi = m.i;
    const latM = (x - M.px[mi]) * M.rx[mi] + (z - M.pz[mi]) * M.rz[mi];
    let best = { path: 0, i: mi, lat: latM, d: Math.abs(latM), fence: this.fence[mi], hard: this.limit[mi] };
    best.over = best.d - best.fence;

    // Shortcut
    const S = this.short, bb = S.bbox;
    const pad = T.outer + 5;
    if (x > bb.minX - pad && x < bb.maxX + pad && z > bb.minZ - pad && z < bb.maxZ + pad) {
      const s = S.nearest(x, z, st.hs);
      st.hs = s.i;
      const si = s.i;
      const latS = (x - S.px[si]) * S.rx[si] + (z - S.pz[si]) * S.rz[si];
      const fence = T.shortcut.limit;
      // open ends: measure straight-line distance
      const d = si === 0 || si === S.N - 1 ? Math.sqrt(s.d2) : Math.abs(latS);
      if (d - fence < best.over) best = { path: 1, i: si, lat: latS, d, fence, hard: T.outer, over: d - fence };
    } else {
      st.hs = -1;
    }

    const P = best.path === 0 ? M : this.short;
    const i = best.i;
    const wall = opts.fenceWalls ? best.fence : best.hard;
    // Height: interpolate along the path
    const along = (x - P.px[i]) * P.tx[i] + (z - P.pz[i]) * P.tz[i];
    const j = P.wrap(along >= 0 ? i + 1 : i - 1);
    const f = Math.min(1, Math.abs(along) / P.spacing);
    let h = P.py[i] + (P.py[j] - P.py[i]) * f;
    const outside = best.d > best.fence + 0.4;
    if (outside && opts.heightFn && !this.flag[i]) h = opts.heightFn(x, z);

    let surface;
    if (outside && opts.waterY != null && h < opts.waterY - 0.2) { surface = 'water'; h = opts.waterY - 0.7; }
    else if (outside) surface = (opts.surfaceFn && opts.surfaceFn(x, z)) || (T.theme === 'snow' ? 'deepsnow' : 'grass');
    else if (best.path === 1) surface = T.shortcut.surface || 'dirt';
    else {
      const zs = this.zoneSurf[i];
      if (Math.abs(best.lat) <= this.roadHalf[i] + 0.3) surface = zs || 'road';
      else surface = zs === 'ice' ? 'ice' : T.theme === 'snow' ? 'snow' : 'verge';
      if (this.flag[i] === 2) surface = 'bridge';
      // ramps
      for (const r of this.ramps) {
        const d = ((i - r.start) + M.N) % M.N;
        if (d < r.n && best.lat >= r.lat[0] && best.lat <= r.lat[1]) {
          h += r.h * (d + (along >= 0 ? f : 0)) / r.n;
          surface = 'ramp';
        }
      }
      for (const p of this.pads) {
        const d = ((i - p.start) + M.N) % M.N;
        if (d < p.n && Math.abs(best.lat - p.lat) < p.w) surface = 'boost';
      }
    }

    const res = {
      h, surface,
      path: best.path, i,
      mainIdx: best.path === 0 ? i : this.shortToMain(i),
      lat: best.lat,
      fenceLat: best.fence,
      tunnel: best.path === 0 && this.flag[i] === 1,
      out: false, cx: x, cz: z, nx: 0, nz: 0,
    };
    if (best.d - wall > 0) {
      const sgn = best.lat >= 0 ? 1 : -1;
      const push = best.d - wall + 0.01;
      res.out = true;
      res.nx = P.rx[i] * sgn; res.nz = P.rz[i] * sgn;
      if (best.path === 1 && (i === 0 || i === P.N - 1)) {
        // push back towards the shortcut end point
        const dx = x - P.px[i], dz = z - P.pz[i];
        const l = Math.hypot(dx, dz) || 1;
        res.nx = dx / l; res.nz = dz / l;
      }
      res.cx = x - res.nx * push;
      res.cz = z - res.nz * push;
    }
    return res;
  }

  // Fraction of a lap from the start line (0..1)
  progressOf(mainIdx) {
    return (((mainIdx - this.startIdx) % this.N) + this.N) % this.N / this.N;
  }

  // Position on the main path: index + lateral offset -> world point
  pointAt(i, lat = 0) {
    const M = this.main;
    i = M.wrap(Math.round(i));
    return { x: M.px[i] + M.rx[i] * lat, y: M.py[i], z: M.pz[i] + M.rz[i] * lat, yaw: Math.atan2(M.tx[i], M.tz[i]) };
  }

  gridSlot(slot) {
    const row = Math.floor(slot / 2), col = slot % 2;
    const back = 9 + row * 7 + col * 3.5;
    const i = this.main.wrap(this.startIdx - Math.round(back / this.main.spacing));
    return this.pointAt(i, col === 0 ? -3 : 3);
  }

  // Respawn point near a main index, a little behind, centred on the road
  respawnPoint(mainIdx) {
    return this.pointAt(this.main.wrap(mainIdx - 6), 0);
  }
}

const _tracks = new Map();
export function getTrack(id = DEFAULT_TRACK) {
  if (!TRACK_DEFS[id]) id = DEFAULT_TRACK;
  if (!_tracks.has(id)) _tracks.set(id, new Track(TRACK_DEFS[id]));
  return _tracks.get(id);
}

// Lap / checkpoint bookkeeping (8 sectors must be passed in order)
export const SECTORS = 16;
export function initLap(k, track) {
  k.lap = 0;              // laps completed
  k.cp = 1;               // next sector we need to reach
  k.prog = track.progressOf(k.mainIdx ?? track.startIdx);
  k.lapStart = 0;
}

// Returns true when a lap was just completed
export function updateLap(k, track) {
  const p = track.progressOf(k.mainIdx);
  const sector = Math.floor(p * SECTORS);
  let done = false;
  if (k.cp < SECTORS) {
    if (sector === k.cp) k.cp++;
  } else if (sector === 0 && k.prog > 0.75) {
    k.lap++;
    k.cp = 1;
    done = true;
  }
  k.prog = p;
  return done;
}

// Total race progress used for ranking. Karts behind the start line at the
// beginning of the race have progress close to 1, so treat that as negative.
export function raceProgress(k) {
  let p = k.prog;
  if (k.lap === 0 && k.cp === 1 && p > 0.5) p -= 1;
  return k.lap + p;
}
