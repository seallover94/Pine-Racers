// Track definitions and the geometry queries both the game and the tests use.
// Coordinates: x/z is the ground plane, y is up. Heading 0 faces +z.

import { clamp, lerp, smoothstep, fbm, rng, catmull, wrapAngle } from './math.js';

const SPACING = 2; // metres between road samples

// Each control point: [x, z, roadWidth, sectionTag]. The tag applies to the
// stretch from that point to the next one ('bridge' | 'tunnel' | undefined).
export const TRACK_DEFS = {
  pines: {
    id: 'pines',
    name: 'Whispering Pines',
    blurb: 'A forest loop with a lake crossing on the old timber bridge.',
    theme: 'forest',
    laps: 3,
    seed: 11,
    hillAmp: 9,
    points: [
      [0, -280, 15], [140, -292, 15], [262, -246, 14], [322, -140, 13],
      [332, -40, 11, 'bridge'], [332, 96, 12], [300, 196, 14], [206, 262, 15],
      [92, 250, 14], [22, 178, 13], [-44, 226, 13], [-142, 282, 15],
      [-252, 232, 15], [-302, 120, 14], [-262, 18, 13], [-302, -92, 13],
      [-252, -202, 15], [-132, -272, 15],
    ],
    water: [{ type: 'lake', x: 342, z: 28, rx: 120, rz: 62, level: -8 }],
    mountains: [{ x: -420, z: 40, r: 200, h: 55 }, { x: 60, z: 440, r: 220, h: 45 }, { x: 520, z: -200, r: 200, h: 50 }],
    itemRows: [0.16, 0.52, 0.8],
    boostPads: [[0.34, 0], [0.67, -3], [0.93, 3]],
    fenceRanges: [[0.06, 0.13, 1], [0.42, 0.48, -1], [0.7, 0.76, 1]],
  },
  sawmill: {
    id: 'sawmill',
    name: 'Sawmill Ridge',
    blurb: 'Snowy switchbacks, a tunnel through the ridge and a narrow suspension bridge.',
    theme: 'snow',
    laps: 3,
    seed: 23,
    hillAmp: 12,
    points: [
      [0, -300, 15], [162, -302, 14], [282, -222, 13], [302, -96, 12, 'tunnel'],
      [292, 62, 13], [262, 172, 14], [152, 232, 14], [60, 214, 13], [14, 260, 11],
      [-24, 264, 9, 'bridge'], [-180, 262, 13], [-282, 182, 14], [-312, 40, 13],
      [-252, -62, 13], [-302, -172, 14], [-182, -272, 15],
    ],
    water: [{ type: 'ravine', x: -100, z: 330, halfWidth: 44, zMin: 200, level: -20 }],
    tunnelMountain: { h: 46 },
    mountains: [{ x: -440, z: -60, r: 220, h: 70 }, { x: 40, z: 470, r: 240, h: 60 }, { x: 500, z: 120, r: 200, h: 65 }, { x: 0, z: -520, r: 200, h: 55 }],
    itemRows: [0.14, 0.5, 0.78],
    boostPads: [[0.4, 0], [0.88, -3]],
    fenceRanges: [[0.6, 0.66, 1], [0.84, 0.9, -1]],
  },
};

export const TRACK_IDS = Object.keys(TRACK_DEFS);

export class Track {
  constructor(def) {
    this.def = def;
    this.id = def.id;
    this.name = def.name;
    this.laps = def.laps;
    this.theme = def.theme;
    this.waterLevel = def.water.length ? def.water[0].level : -100;
    this._build();
    this._buildGrid();
    this._computeElevation();
    this._buildObstacles();
    this._buildItems();
  }

  _build() {
    const P = this.def.points;
    const n = P.length;
    // Rough segment lengths decide how many samples each segment gets.
    const xs = [], zs = [], ws = [], tags = [];
    for (let i = 0; i < n; i++) {
      const p0 = P[(i - 1 + n) % n], p1 = P[i], p2 = P[(i + 1) % n], p3 = P[(i + 2) % n];
      const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      const steps = Math.max(4, Math.round(len / SPACING) * 2);
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        xs.push(catmull(p0[0], p1[0], p2[0], p3[0], t));
        zs.push(catmull(p0[1], p1[1], p2[1], p3[1], t));
        ws.push(lerp(p1[2], p2[2], smoothstep(0, 1, t)));
        tags.push(p1[3] || null);
      }
    }
    // Resample at even spacing.
    const cum = [0];
    for (let i = 1; i <= xs.length; i++) {
      const a = i - 1, b = i % xs.length;
      cum.push(cum[a] + Math.hypot(xs[b] - xs[a], zs[b] - zs[a]));
    }
    const total = cum[xs.length];
    const count = Math.round(total / SPACING);
    this.count = count;
    this.length = total;
    this.spacing = total / count;
    this.x = new Float32Array(count);
    this.z = new Float32Array(count);
    this.w = new Float32Array(count);
    this.y = new Float32Array(count);
    this.tx = new Float32Array(count);
    this.tz = new Float32Array(count);
    this.curv = new Float32Array(count);
    this.tag = new Array(count);
    let j = 0;
    for (let i = 0; i < count; i++) {
      const d = i * this.spacing;
      while (cum[j + 1] < d) j++;
      const t = (d - cum[j]) / Math.max(1e-6, cum[j + 1] - cum[j]);
      const b = (j + 1) % xs.length;
      this.x[i] = lerp(xs[j], xs[b], t);
      this.z[i] = lerp(zs[j], zs[b], t);
      this.w[i] = lerp(ws[j], ws[b], t) / 2; // stored as half width
      this.tag[i] = tags[j];
    }
    for (let i = 0; i < count; i++) {
      const a = (i - 1 + count) % count, b = (i + 1) % count;
      const dx = this.x[b] - this.x[a], dz = this.z[b] - this.z[a];
      const l = Math.hypot(dx, dz);
      this.tx[i] = dx / l;
      this.tz[i] = dz / l;
    }
    for (let i = 0; i < count; i++) {
      const a = (i - 4 + count) % count, b = (i + 4) % count;
      const ha = Math.atan2(this.tx[a], this.tz[a]), hb = Math.atan2(this.tx[b], this.tz[b]);
      this.curv[i] = wrapAngle(hb - ha) / (8 * this.spacing);
    }
  }

  _buildGrid() {
    this.cell = 24;
    this.grid = new Map();
    for (let i = 0; i < this.count; i++) {
      const k = this._key(Math.floor(this.x[i] / this.cell), Math.floor(this.z[i] / this.cell));
      let arr = this.grid.get(k);
      if (!arr) this.grid.set(k, (arr = []));
      arr.push(i);
    }
  }

  _key(cx, cz) { return cx * 73856093 ^ cz * 19349663; }

  /** Base rolling hills before the road is cut in. */
  baseHeight(x, z) {
    const s = this.def.seed;
    return fbm(x / 190, z / 190, s, 3) * this.def.hillAmp + fbm(x / 55, z / 55, s + 5, 2) * 2.2;
  }

  _computeElevation() {
    const n = this.count;
    let y = new Float32Array(n);
    for (let i = 0; i < n; i++) y[i] = this.baseHeight(this.x[i], this.z[i]);
    for (let pass = 0; pass < 6; pass++) {
      const out = new Float32Array(n);
      const win = 12;
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let k = -win; k <= win; k++) s += y[(i + k + n) % n];
        out[i] = s / (win * 2 + 1);
      }
      y = out;
    }
    // Bridges sit above the water.
    for (let i = 0; i < n; i++) {
      if (this.tag[i] === 'bridge') y[i] = Math.max(y[i], this.waterLevel + (this.theme === 'snow' ? 24 : 4.5));
    }
    // Ramps onto bridges: never steeper than MAX_GRADE, then a light smooth.
    const MAX_GRADE = 0.07;
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < 2 * n; i++) {
        const a = i % n, b = (i + 1) % n;
        if (this.tag[b] !== 'bridge') y[b] = Math.max(y[b], y[a] - MAX_GRADE * this.spacing);
      }
      for (let i = 2 * n; i > 0; i--) {
        const a = i % n, b = (i - 1) % n;
        if (this.tag[b] !== 'bridge') y[b] = Math.max(y[b], y[a] - MAX_GRADE * this.spacing);
      }
    }
    for (let pass = 0; pass < 3; pass++) {
      const out = Float32Array.from(y);
      for (let i = 0; i < n; i++) {
        if (this.tag[i] === 'bridge') continue;
        let s = 0;
        for (let k = -4; k <= 4; k++) s += y[(i + k + n) % n];
        out[i] = Math.max(y[i] - 0.3, s / 9);
      }
      y = out;
    }
    this.y = y;
  }

  /** Find the nearest road point. hint narrows the search for moving cars. */
  nearest(x, z, hint = -1) {
    let best = -1, bestD = Infinity;
    if (hint >= 0) {
      for (let k = -30; k <= 30; k++) {
        const i = (hint + k + this.count) % this.count;
        const d = (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      }
      if (bestD < 60 * 60) return best;
    }
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    let foundAt = -1;
    for (let r = 0; r < 30; r++) {
      for (let gx = cx - r; gx <= cx + r; gx++) {
        for (let gz = cz - r; gz <= cz + r; gz++) {
          if (Math.max(Math.abs(gx - cx), Math.abs(gz - cz)) !== r) continue; // ring only
          const arr = this.grid.get(this._key(gx, gz));
          if (!arr) continue;
          for (const i of arr) {
            const d = (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2;
            if (d < bestD) { bestD = d; best = i; }
          }
        }
      }
      if (best >= 0 && foundAt < 0) foundAt = r;
      if (foundAt >= 0 && r >= foundAt + 1) break;
    }
    if (best < 0) {
      for (let i = 0; i < this.count; i++) {
        const d = (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      }
    }
    return best;
  }

  /** Full road query: index, distance along lap, signed lateral offset (+ = left), road height. */
  query(x, z, hint = -1) {
    const i = this.nearest(x, z, hint);
    const n = this.count;
    // Project onto the segment between i and its neighbour for smooth values.
    const dx = x - this.x[i], dz = z - this.z[i];
    let along = dx * this.tx[i] + dz * this.tz[i];
    let j = along >= 0 ? (i + 1) % n : (i - 1 + n) % n;
    let t = clamp(Math.abs(along) / this.spacing, 0, 1);
    const tx = lerp(this.tx[i], this.tx[j], t), tz = lerp(this.tz[i], this.tz[j], t);
    const px = lerp(this.x[i], this.x[j], t), pz = lerp(this.z[i], this.z[j], t);
    const lateral = (x - px) * tz - (z - pz) * tx;
    let dist = i * this.spacing + along;
    if (dist < 0) dist += this.length;
    if (dist >= this.length) dist -= this.length;
    return {
      index: i,
      dist,
      lateral,
      halfWidth: lerp(this.w[i], this.w[j], t),
      roadY: lerp(this.y[i], this.y[j], t),
      tag: this.tag[i],
      tx, tz,
    };
  }

  _water(x, z) {
    let carve = 0, level = -100;
    for (const w of this.def.water) {
      if (w.type === 'lake') {
        const e = Math.hypot((x - w.x) / w.rx, (z - w.z) / w.rz);
        const f = smoothstep(1.05, 0.7, e);
        if (f > carve) { carve = f; level = w.level; }
      } else if (w.type === 'ravine') {
        const lat = Math.abs(x - w.x);
        const f = smoothstep(w.halfWidth + 22, w.halfWidth - 8, lat) * smoothstep(w.zMin, w.zMin + 40, z);
        if (f > carve) { carve = f; level = w.level; }
      }
    }
    return { carve, level };
  }

  _mountain(x, z) {
    let h = 0;
    for (const m of this.def.mountains || []) {
      const d = Math.hypot(x - m.x, z - m.z) / m.r;
      h += m.h * (1 - smoothstep(0.15, 1, d));
    }
    return h;
  }

  /** Height of the natural ground (with the road cut in), ignoring bridge decks. */
  terrainHeight(x, z, q = null) {
    q = q || this.query(x, z);
    let h = this.baseHeight(x, z) + this._mountain(x, z);
    // The world rises toward its edges so the map feels like a valley.
    const r = Math.hypot(x, z);
    h += smoothstep(380, 560, r) * 40;
    const d = Math.abs(q.lateral);
    if (q.tag === 'tunnel' && this.def.tunnelMountain) {
      h += this.def.tunnelMountain.h * (1 - smoothstep(q.halfWidth + 10, q.halfWidth + 90, d));
    } else if (this.def.tunnelMountain) {
      const ti = this._tunnelInfo();
      if (ti) {
        const mx = ti.cx, mz = ti.cz;
        const dd = Math.hypot(x - mx, z - mz);
        h += this.def.tunnelMountain.h * (1 - smoothstep(ti.half + 10, ti.half + 70, dd)) * 0.85;
      }
    }
    const w = this._water(x, z);
    if (w.carve > 0) h = lerp(h, w.level - (this.theme === 'snow' ? 3 : 3.5), w.carve);
    if (q.tag !== 'bridge') {
      const inner = q.halfWidth + 1.5, outer = q.halfWidth + (q.tag === 'tunnel' ? 6 : 16);
      h = lerp(q.roadY - 0.08, h, smoothstep(inner, outer, d));
    }
    return h;
  }

  _tunnelInfo() {
    if (this._ti !== undefined) return this._ti;
    let first = -1, last = -1;
    for (let i = 0; i < this.count; i++) if (this.tag[i] === 'tunnel') { if (first < 0) first = i; last = i; }
    if (first < 0) return (this._ti = null);
    const mid = Math.floor((first + last) / 2);
    this._ti = { first, last, cx: this.x[mid], cz: this.z[mid], half: ((last - first) * this.spacing) / 2 };
    return this._ti;
  }

  /** Ground the car rests on, plus what kind of surface it is. */
  ground(x, z, hint = -1) {
    const q = this.query(x, z, hint);
    const d = Math.abs(q.lateral);
    let y, surface;
    if (d <= q.halfWidth + 0.6) {
      y = q.roadY;
      surface = 'road';
    } else {
      y = this.terrainHeight(x, z, q);
      surface = this.theme === 'snow' ? 'snow' : 'grass';
      if (y < this.waterLevel - 0.2) { y = this.waterLevel - 0.6; surface = 'water'; }
    }
    const walled = q.tag === 'bridge' || q.tag === 'tunnel';
    return { ...q, y, surface, walled, outer: q.halfWidth + 34 };
  }

  /** Position and heading of a road point at distance d and lateral offset. */
  pointAt(dist, lateral = 0) {
    dist = ((dist % this.length) + this.length) % this.length;
    const f = dist / this.spacing;
    const i = Math.floor(f) % this.count, j = (i + 1) % this.count, t = f - Math.floor(f);
    const tx = lerp(this.tx[i], this.tx[j], t), tz = lerp(this.tz[i], this.tz[j], t);
    const x = lerp(this.x[i], this.x[j], t) + tz * lateral;
    const z = lerp(this.z[i], this.z[j], t) - tx * lateral;
    return { x, z, y: lerp(this.y[i], this.y[j], t), heading: Math.atan2(tx, tz), index: i, halfWidth: lerp(this.w[i], this.w[j], t) };
  }

  /** Starting grid: two columns behind the line. */
  gridSlot(slot) {
    const row = Math.floor(slot / 2), col = slot % 2;
    return this.pointAt(-8 - row * 7, col ? -3.2 : 3.2);
  }

  _buildObstacles() {
    const R = rng(this.def.seed * 97);
    const obs = [];
    const snow = this.theme === 'snow';
    const okSpot = (x, z, clear) => {
      const q = this.query(x, z);
      if (Math.abs(q.lateral) < q.halfWidth + clear) return null;
      const w = this._water(x, z);
      if (w.carve > 0.15) return null;
      // Keep the tunnel cover and bridge abutments clear.
      if (q.tag === 'tunnel' || q.tag === 'bridge') return null;
      return q;
    };
    // Trees near the road (solid) and further away (decor only, still solid).
    for (let i = 0; i < this.count; i += 3) {
      for (const side of [-1, 1]) {
        if (R() < 0.45) continue;
        const off = this.w[i] + 9 + R() * 40;
        const x = this.x[i] + this.tz[i] * off * side + (R() - 0.5) * 6;
        const z = this.z[i] - this.tx[i] * off * side + (R() - 0.5) * 6;
        if (!okSpot(x, z, 8)) continue;
        obs.push({ type: 'tree', x, z, r: 0.9, s: 0.8 + R() * 0.7, solid: true });
      }
    }
    // Background forest
    for (let k = 0; k < 900; k++) {
      const x = (R() - 0.5) * 1100, z = (R() - 0.5) * 1100;
      if (!okSpot(x, z, 45)) continue;
      obs.push({ type: 'tree', x, z, r: 1.0, s: 0.9 + R() * 1.0, solid: true, far: true });
    }
    // Boulders
    for (let k = 0; k < 60; k++) {
      const i = Math.floor(R() * this.count);
      const side = R() < 0.5 ? -1 : 1;
      const off = this.w[i] + 6 + R() * 14;
      const x = this.x[i] + this.tz[i] * off * side, z = this.z[i] - this.tx[i] * off * side;
      if (!okSpot(x, z, 5)) continue;
      obs.push({ type: 'rock', x, z, r: 1.4 + R() * 1.4, solid: true });
    }
    // Bushes (breakable)
    for (let k = 0; k < 90; k++) {
      const i = Math.floor(R() * this.count);
      const side = R() < 0.5 ? -1 : 1;
      const off = this.w[i] + 2 + R() * 7;
      const x = this.x[i] + this.tz[i] * off * side, z = this.z[i] - this.tx[i] * off * side;
      if (!okSpot(x, z, 1.5)) continue;
      obs.push({ type: 'bush', x, z, r: 1.0, solid: false, breakable: true, snow });
    }
    // Fence runs on the outside of some corners (breakable panels).
    for (const [a, b, side] of this.def.fenceRanges) {
      const i0 = Math.floor(a * this.count), i1 = Math.floor(b * this.count);
      for (let i = i0; i < i1; i += 2) {
        const off = this.w[i] + 4.5;
        const x = this.x[i] + this.tz[i] * off * side, z = this.z[i] - this.tx[i] * off * side;
        if (!okSpot(x, z, 3)) continue;
        obs.push({ type: 'fence', x, z, r: 1.3, heading: Math.atan2(this.tx[i], this.tz[i]), solid: false, breakable: true });
      }
    }
    obs.forEach((o, i) => (o.id = i));
    this.obstacles = obs;
    this.obsGrid = new Map();
    for (const o of obs) {
      const k = this._key(Math.floor(o.x / this.cell), Math.floor(o.z / this.cell));
      let arr = this.obsGrid.get(k);
      if (!arr) this.obsGrid.set(k, (arr = []));
      arr.push(o);
    }
  }

  obstaclesNear(x, z) {
    const out = [];
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gz = cz - 1; gz <= cz + 1; gz++) {
      const arr = this.obsGrid.get(this._key(gx, gz));
      if (arr) out.push(...arr);
    }
    return out;
  }

  _buildItems() {
    this.itemBoxes = [];
    for (const f of this.def.itemRows) {
      const d = f * this.length;
      const hw = this.pointAt(d).halfWidth;
      for (let k = 0; k < 4; k++) {
        const lat = lerp(-hw + 2, hw - 2, k / 3);
        const p = this.pointAt(d, lat);
        this.itemBoxes.push({ id: this.itemBoxes.length, x: p.x, z: p.z, y: p.y + 1.2, active: true, respawn: 0 });
      }
    }
    this.boostPads = this.def.boostPads.map(([f, lat], id) => {
      const p = this.pointAt(f * this.length, lat);
      return { id, x: p.x, z: p.z, y: p.y, heading: p.heading, dist: f * this.length, lateral: lat, len: 7, halfWidth: 2.2 };
    });
  }

  /** Lap checkpoints: quarter marks a car must pass in order. */
  checkpointOf(dist) { return Math.floor((dist / this.length) * 4) % 4; }
}

const cache = {};
export function getTrack(id) {
  if (!cache[id]) cache[id] = new Track(TRACK_DEFS[id]);
  return cache[id];
}
