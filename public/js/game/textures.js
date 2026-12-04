// Textures made in code (no image downloads): asphalt, grass, dirt, rock,
// bark, wood planks, painted siding, roof shingles and matching normal maps.
import * as THREE from 'three';
import { rng } from './util.js';

const SIZE = 512;

// tileable value noise on a grid
function tileNoise(size, cells, seed) {
  const r = rng(seed);
  const g = new Float32Array(cells * cells);
  for (let i = 0; i < g.length; i++) g[i] = r();
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells, fy = (y / size) * cells;
      const ix = Math.floor(fx), iy = Math.floor(fy);
      const tx = fx - ix, ty = fy - iy;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const a = g[(iy % cells) * cells + (ix % cells)], b = g[(iy % cells) * cells + ((ix + 1) % cells)];
      const c = g[((iy + 1) % cells) * cells + (ix % cells)], d = g[((iy + 1) % cells) * cells + ((ix + 1) % cells)];
      out[y * size + x] = a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    }
  }
  return out;
}

function fractal(size, seed, octaves = [[4, 0.5], [8, 0.25], [16, 0.15], [32, 0.1]]) {
  const out = new Float32Array(size * size);
  octaves.forEach(([cells, amp], i) => {
    const n = tileNoise(size, cells, seed + i * 101);
    for (let k = 0; k < out.length; k++) out[k] += n[k] * amp;
  });
  return out;
}

function toTexture(canvas, srgb = true, repeat = true) {
  const t = new THREE.CanvasTexture(canvas);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

function makeCanvas(size = SIZE) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return c;
}

// height array -> normal map texture
function normalFromHeight(h, size, strength) {
  const c = makeCanvas(size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const l = h[y * size + ((x - 1 + size) % size)], rr = h[y * size + ((x + 1) % size)];
      const u = h[((y - 1 + size) % size) * size + x], d = h[((y + 1) % size) * size + x];
      let nx = (l - rr) * strength, ny = (u - d) * strength, nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len; ny /= len; nz /= len;
      const i = (y * size + x) * 4;
      img.data[i] = (nx * 0.5 + 0.5) * 255;
      img.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      img.data[i + 2] = (nz * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return toTexture(c, false);
}

function paint(size, h, colorFn) {
  const c = makeCanvas(size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let k = 0; k < size * size; k++) {
    const [r, g, b] = colorFn(h[k], k);
    img.data[k * 4] = r; img.data[k * 4 + 1] = g; img.data[k * 4 + 2] = b; img.data[k * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

let cache = null;

export function getTextures() {
  if (cache) return cache;
  const r = rng(99);

  // ---- asphalt: dark grey with stone speckles and worn patches ----
  const aH = fractal(SIZE, 11);
  const speck = new Float32Array(SIZE * SIZE);
  for (let k = 0; k < speck.length; k++) speck[k] = r() < 0.08 ? r() * 0.5 : 0;
  const asphaltC = paint(SIZE, aH, (v, k) => {
    const s = speck[k];
    const base = 62 + v * 26 + s * 70;
    return [base * 0.98, base, base * 1.04];
  });
  const aHeight = new Float32Array(SIZE * SIZE);
  for (let k = 0; k < aHeight.length; k++) aHeight[k] = aH[k] * 0.4 + speck[k] * 2.2;

  // ---- grass detail (grey, tinted by the terrain colours) ----
  const gH = fractal(SIZE, 21, [[8, 0.4], [32, 0.3], [64, 0.3]]);
  const grassC = paint(SIZE, gH, (v) => { const b = 190 + v * 65; return [b, b, b * 0.96]; });
  {
    const ctx = grassC.getContext('2d');
    for (let i = 0; i < 9000; i++) {
      const x = r() * SIZE, y = r() * SIZE, len = 3 + r() * 7, a = -Math.PI / 2 + (r() - 0.5) * 0.9;
      const shade = r() < 0.5 ? 'rgba(255,255,240,0.18)' : 'rgba(40,60,20,0.16)';
      ctx.strokeStyle = shade; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len); ctx.stroke();
    }
  }

  // ---- dirt ----
  const dH = fractal(SIZE, 31);
  const dirtC = paint(SIZE, dH, (v, k) => {
    const pebble = speck[(k * 7) % speck.length] * 120;
    return [118 + v * 50 + pebble * 0.6, 88 + v * 38 + pebble * 0.5, 60 + v * 26 + pebble * 0.4];
  });
  const dHeight = new Float32Array(SIZE * SIZE);
  for (let k = 0; k < dHeight.length; k++) dHeight[k] = dH[k] + speck[(k * 7) % speck.length] * 1.5;

  // ---- rock ----
  const rH = fractal(SIZE, 41, [[3, 0.45], [9, 0.3], [27, 0.15], [64, 0.1]]);
  const rockC = paint(SIZE, rH, (v) => { const b = 105 + v * 85; return [b, b * 0.98, b * 0.93]; });

  // ---- bark: vertical grooves ----
  const bH = new Float32Array(SIZE * SIZE);
  const bn = tileNoise(SIZE, 16, 51);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const groove = Math.abs(Math.sin((x / SIZE) * Math.PI * 18 + bn[y * SIZE + x] * 4));
    bH[y * SIZE + x] = groove * 0.7 + bn[(y * 3 % SIZE) * SIZE + x] * 0.3;
  }
  const barkC = paint(SIZE, bH, (v) => [62 + v * 50, 44 + v * 34, 30 + v * 22]);

  // ---- wood planks (fences, bridge) ----
  const wn = tileNoise(SIZE, 8, 61);
  const woodH = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const plank = Math.floor((y / SIZE) * 4);
    const seam = (y % (SIZE / 4)) < 3 ? -0.6 : 0;
    const grain = Math.sin((x / SIZE) * 40 + wn[y * SIZE + x] * 8 + plank * 3) * 0.5 + 0.5;
    woodH[y * SIZE + x] = grain * 0.4 + plank * 0.07 + seam;
  }
  const woodC = paint(SIZE, woodH, (v) => [128 + v * 70, 90 + v * 48, 56 + v * 30]);

  // ---- red painted siding for the cabin ----
  const sidingC = paint(SIZE, woodH, (v) => [150 + v * 40, 45 + v * 15, 36 + v * 10]);

  // ---- roof shingles ----
  const shH = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const row = Math.floor(y / 32);
    const off = row % 2 ? 16 : 0;
    const inRow = (y % 32) / 32;
    const edge = ((x + off) % 32) < 2 ? -0.4 : 0;
    shH[y * SIZE + x] = inRow * 0.6 + edge + aH[y * SIZE + x] * 0.3;
  }
  const shingleC = paint(SIZE, shH, (v) => [58 + v * 35, 48 + v * 28, 44 + v * 24]);

  cache = {
    asphalt: toTexture(asphaltC), asphaltN: normalFromHeight(aHeight, SIZE, 2.2),
    grass: toTexture(grassC), grassN: normalFromHeight(gH, SIZE, 3),
    dirt: toTexture(dirtC), dirtN: normalFromHeight(dHeight, SIZE, 3),
    rock: toTexture(rockC), rockN: normalFromHeight(rH, SIZE, 5),
    bark: toTexture(barkC), barkN: normalFromHeight(bH, SIZE, 4),
    wood: toTexture(woodC), woodN: normalFromHeight(woodH, SIZE, 3),
    siding: toTexture(sidingC), shingles: toTexture(shingleC), shinglesN: normalFromHeight(shH, SIZE, 4),
    water: makeWaterNormals(),
    cloud: makeCloudSprite(),
    glow: makeGlow(),
  };
  return cache;
}

// Rippling water normals
function makeWaterNormals() {
  const h = fractal(256, 71, [[6, 0.4], [12, 0.3], [24, 0.2], [48, 0.1]]);
  return normalFromHeight(h, 256, 6);
}

// Soft fluffy cloud puff for sprites
function makeCloudSprite() {
  const c = makeCanvas(256);
  const ctx = c.getContext('2d');
  const r = rng(5);
  for (let i = 0; i < 26; i++) {
    const x = 50 + r() * 156, y = 90 + r() * 80, rad = 28 + r() * 48;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    const shade = 235 + Math.floor(r() * 20);
    g.addColorStop(0, `rgba(${shade},${shade},${shade + 3},0.55)`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
  }
  // shade the underside
  const g = ctx.createLinearGradient(0, 80, 0, 220);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(1, 'rgba(150,160,175,0.35)');
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = g; ctx.fillRect(0, 0, 256, 256);
  return toTexture(c, true, false);
}

function makeGlow() {
  const c = makeCanvas(128);
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128);
  return toTexture(c, true, false);
}
