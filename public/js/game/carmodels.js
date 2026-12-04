// The car models: free CC0 models from Kenney's Car Kit (glTF) and
// Quaternius' LowPoly Cars (OBJ), loaded once at start-up and turned into
// "templates" the KartModel class copies. Every template is normalised the
// same way: car facing +z, wheels touching y = 0, each wheel centred on its
// axle so it can spin and steer, and sized so the wheelbase matches the car's
// physics. Paint is done by repainting the body's colour swatch in the
// texture, keeping its shading.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { CARS } from '/shared/config.js';

const BASE = '/assets/cars/';
// file, and how much to scale it up (wheelbase in metres = model wheelbase * scale)
export const CAR_MODEL_FILES = {
  sports: { glb: 'kenney/sedan-sports.glb' },
  pickup: { glb: 'kenney/suv.glb' },
  wedge: { glb: 'kenney/race-future.glb' },
  buggy: { glb: 'kenney/kart-oobi.glb', kart: true },
  kart: { glb: 'kenney/kart-oopi.glb', kart: true },
  formula: { glb: 'kenney/race.glb' },
  hatch: { glb: 'kenney/hatchback-sports.glb' },
  retro: { obj: 'quaternius/RaceCar.obj', tex: 'quaternius/RaceCarTexture.png' },
  coupe: { obj: 'quaternius/BasicCar.obj', tex: 'quaternius/CarTexture.png' },
};

export const TEMPLATES = {};
// Wheel styles you can fit in the garage (Kenney wheels): style -> file
export const WHEEL_FILES = { classic: 'wheel-default', racing: 'wheel-racing', dark: 'wheel-dark', chunky: 'wheel-truck' };
const WHEELS = {};

export async function loadCarModels() {
  const gltf = new GLTFLoader();
  const obj = new OBJLoader();
  const tex = new THREE.TextureLoader();
  const jobs = Object.entries(CAR_MODEL_FILES).map(async ([id, spec]) => {
    try {
      let scene;
      if (spec.glb) scene = (await gltf.loadAsync(BASE + spec.glb)).scene;
      else {
        scene = await obj.loadAsync(BASE + spec.obj);
        const map = await tex.loadAsync(BASE + spec.tex);
        map.colorSpace = THREE.SRGBColorSpace;
        map.magFilter = THREE.NearestFilter;
        map.minFilter = THREE.NearestFilter;
        const m = new THREE.MeshStandardMaterial({ map, roughness: 0.55, metalness: 0.1 });
        scene.traverse((o) => { if (o.isMesh) o.material = m; });
      }
      TEMPLATES[id] = buildTemplate(id, scene, spec);
    } catch (e) {
      console.warn('Car model failed to load, using the built-in one:', id, e);
    }
  });
  const wheelJobs = Object.entries(WHEEL_FILES).map(async ([name, file]) => {
    try {
      const sc = (await gltf.loadAsync(BASE + 'kenney/' + file + '.glb')).scene;
      sc.updateMatrixWorld(true);
      let mesh = null;
      sc.traverse((o) => { if (o.isMesh && !mesh) mesh = o; });
      const g = repairNormals(mesh.geometry.clone().applyMatrix4(mesh.matrixWorld));
      g.computeBoundingBox();
      const c = g.boundingBox.getCenter(new THREE.Vector3());
      g.translate(-c.x, -c.y, -c.z);
      g.computeBoundingBox();
      WHEELS[name] = { g, material: mesh.material, width: g.boundingBox.max.x - g.boundingBox.min.x, r: (g.boundingBox.max.y - g.boundingBox.min.y) / 2 };
    } catch (e) { console.warn('Wheel model failed to load:', name, e); }
  });
  await Promise.all([...jobs, ...wheelJobs]);
  return TEMPLATES;
}

// Some exported models are inside out (faces wound the wrong way), which
// hides the outside of the car. A closed mesh has a positive signed volume
// when its faces point outwards; flip any part that comes out negative.
function fixInsideOut(g, material) {
  // two-sided materials draw both faces anyway: leave those parts alone
  if (material && material.side === THREE.DoubleSide) return g;
  const pos = g.attributes.position;
  const idx = g.index;
  const n = idx ? idx.count : pos.count;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let vol = 0;
  for (let i = 0; i < n; i += 3) {
    a.fromBufferAttribute(pos, idx ? idx.getX(i) : i);
    b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1);
    c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2);
    vol += a.dot(b.cross(c));
  }
  if (vol >= 0) return g;
  if (idx) {
    const arr = idx.array;
    for (let i = 0; i < arr.length; i += 3) { const t = arr[i + 1]; arr[i + 1] = arr[i + 2]; arr[i + 2] = t; }
    idx.needsUpdate = true;
  } else {
    for (const name of Object.keys(g.attributes)) {
      const at = g.attributes[name], s = at.itemSize, arr = at.array;
      for (let i = 0; i < at.count; i += 3) {
        for (let k = 0; k < s; k++) { const t = arr[(i + 1) * s + k]; arr[(i + 1) * s + k] = arr[(i + 2) * s + k]; arr[(i + 2) * s + k] = t; }
      }
      at.needsUpdate = true;
    }
  }
  // turn the model's own normals round (recalculating them can leave
  // zero-length normals, which render as black squares through the glow)
  const nrm = g.attributes.normal;
  if (nrm) {
    // keep the file's normals if they already agree with the (now outward) faces
    let agree = 0;
    const fn = new THREE.Vector3(), vn = new THREE.Vector3();
    const idx2 = g.index, n2 = idx2 ? idx2.count : pos.count;
    for (let i = 0; i < n2; i += 3) {
      const i0 = idx2 ? idx2.getX(i) : i, i1 = idx2 ? idx2.getX(i + 1) : i + 1, i2 = idx2 ? idx2.getX(i + 2) : i + 2;
      a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); c.fromBufferAttribute(pos, i2);
      fn.subVectors(c, b).cross(a.clone().sub(b));
      vn.fromBufferAttribute(nrm, i0);
      agree += Math.sign(fn.dot(vn));
    }
    if (agree < 0) {
      for (let i = 0; i < nrm.array.length; i++) nrm.array[i] = -nrm.array[i];
      nrm.needsUpdate = true;
    }
  } else g.computeVertexNormals();
  return g;
}

// Any normal of zero length makes the lighting maths produce NaN, which the
// glow (bloom) effect smears into black boxes. Give those vertices the
// direction of a face they belong to.
function repairNormals(g) {
  let nrm = g.attributes.normal;
  if (!nrm) { g.computeVertexNormals(); nrm = g.attributes.normal; }
  const pos = g.attributes.position, idx = g.index;
  const bad = [];
  for (let i = 0; i < nrm.count; i++) {
    const x = nrm.getX(i), y = nrm.getY(i), z = nrm.getZ(i);
    const l = Math.hypot(x, y, z);
    if (!(l > 1e-4) || !Number.isFinite(l)) bad.push(i);
    else if (Math.abs(l - 1) > 1e-3) nrm.setXYZ(i, x / l, y / l, z / l);
  }
  if (bad.length) {
    const fix = new Set(bad);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), cc = new THREE.Vector3(), fn = new THREE.Vector3();
    const n = idx ? idx.count : pos.count;
    for (let t = 0; t < n && fix.size; t += 3) {
      const i0 = idx ? idx.getX(t) : t, i1 = idx ? idx.getX(t + 1) : t + 1, i2 = idx ? idx.getX(t + 2) : t + 2;
      if (!fix.has(i0) && !fix.has(i1) && !fix.has(i2)) continue;
      a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); cc.fromBufferAttribute(pos, i2);
      fn.subVectors(cc, b).cross(a.clone().sub(b));
      if (fn.lengthSq() < 1e-12) continue; // a zero-area triangle: try another one
      fn.normalize();
      for (const v of [i0, i1, i2]) if (fix.has(v)) { nrm.setXYZ(v, fn.x, fn.y, fn.z); fix.delete(v); }
    }
    for (const v of fix) nrm.setXYZ(v, 0, 1, 0); // only in zero-area triangles: harmless
  }
  nrm.needsUpdate = true;
  return g;
}

function buildTemplate(id, scene, spec) {
  scene.updateMatrixWorld(true);
  const wheelParts = [], bodyParts = [];
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const name = (o.name + ' ' + (o.parent ? o.parent.name : '')).toLowerCase();
    const g = repairNormals(fixInsideOut(o.geometry.clone().applyMatrix4(o.matrixWorld), o.material));
    (/wheel/.test(name) ? wheelParts : bodyParts).push({ g, material: o.material, name, character: /character/.test(name) });
  });
  // wheels: centre of each wheel (or wheel pair) and its radius
  let wheels = wheelParts.map((p) => {
    p.g.computeBoundingBox();
    const bb = p.g.boundingBox;
    const c = bb.getCenter(new THREE.Vector3());
    const r = (bb.max.y - bb.min.y) / 2;
    return { ...p, c, r, pair: bb.max.x - bb.min.x > r * 2.5 };
  });
  // only wheels that touch the ground are road wheels (an SUV's spare wheel isn't)
  const lowest = Math.min(...wheels.map((w) => w.c.y - w.r));
  for (const w of wheels.filter((w) => w.c.y - w.r > lowest + 0.05)) bodyParts.push(w);
  wheels = wheels.filter((w) => w.c.y - w.r <= lowest + 0.05);
  // the wheelbase decides the scale: it must match the physics car
  const zs = wheels.map((w) => w.c.z);
  const frontZ = Math.max(...zs), backZ = Math.min(...zs);
  const car = CARS[id];
  const s = (car.a + car.b) / Math.max(0.1, frontZ - backZ);
  // centre between the axles at the car's centre of mass; wheels on the ground
  const groundY = Math.min(...wheels.map((w) => w.c.y - w.r));
  const zMid = backZ + (car.b / (car.a + car.b)) * (frontZ - backZ);
  const toCar = new THREE.Matrix4().makeScale(s, s, s).multiply(new THREE.Matrix4().makeTranslation(0, -groundY, -zMid));
  const body = bodyParts.map((p) => { p.g.applyMatrix4(toCar); return p; });
  wheels = wheels.map((w) => {
    w.g.applyMatrix4(toCar);
    const c = w.c.clone().applyMatrix4(toCar);
    w.g.translate(-c.x, -c.y, -c.z); // spin about its own centre
    w.g.computeBoundingBox();
    const width = w.g.boundingBox.max.x - w.g.boundingBox.min.x;
    return { g: w.g, material: w.material, pos: c, r: w.r * s, width, front: w.c.z > (frontZ + backZ) / 2, pair: w.pair };
  });
  // body size, for the exhaust, cameras and paint
  const box = new THREE.Box3();
  for (const p of body) { p.g.computeBoundingBox(); box.union(p.g.boundingBox); }
  for (const g of [...body.map((p) => p.g), ...wheels.map((w) => w.g)]) g.userData.shared = true;
  const rear = wheels.filter((w) => !w.front);
  const halfTrack = Math.max(...wheels.map((w) => Math.abs(w.pos.x))) || 0.9;
  const rearZ = rear.length ? rear[0].pos.z : box.min.z * 0.7;
  // hood and cockpit camera spots (x = left, y = up, z = forward)
  const top = box.max.y, len = box.max.z - box.min.z;
  const cam = spec.kart
    ? { hood: [0, top * 0.62, box.max.z * 0.55], cockpit: [0, top * 0.86, -len * 0.08], dash: 0.5 }
    : { hood: [0, top * 0.8 + 0.12, box.max.z * 0.38], cockpit: [halfTrack * 0.35, top * 0.7, -len * 0.06], dash: 0.55 };
  return {
    id, body, wheels, box, cam, kart: !!spec.kart,
    decal: findDecalSpot(body, box, !!spec.kart),
    canRestyleWheels: wheels.length === 4 && wheels.every((w) => !w.pair),
    exhaust: new THREE.Vector3(0, Math.min(box.max.y * 0.35, 0.7), box.min.z + 0.05),
    rearL: new THREE.Vector3(halfTrack, 0.05, rearZ),
    rearR: new THREE.Vector3(-halfTrack, 0.05, rearZ),
    paint: findPaintSwatch(body),
  };
}

// ---------------------------------------------------------------
// Paint: find the colour swatch most of the (colourful) body uses
// ---------------------------------------------------------------
function imageData(texture) {
  const img = texture.image;
  if (!img || !img.width) return null;
  if (texture.userData.pixels) return texture.userData.pixels;
  const cv = document.createElement('canvas');
  cv.width = img.width; cv.height = img.height;
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  texture.userData.pixels = ctx.getImageData(0, 0, cv.width, cv.height);
  return texture.userData.pixels;
}

// Split a texture into colour swatches: neighbouring pixels that change only
// gradually belong to the same swatch (so a shaded gradient is one swatch)
function swatchLabels(texture, data) {
  if (texture.userData.labels) return texture.userData.labels;
  const W = data.width, H = data.height, px = data.data;
  const labels = new Int32Array(W * H).fill(-1);
  let next = 0;
  for (let start = 0; start < W * H; start++) {
    if (labels[start] >= 0) continue;
    const id = next++;
    labels[start] = id;
    const stack = [start];
    while (stack.length) {
      const i = stack.pop();
      const x = i % W, y = (i - x) / W, o = i * 4;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const j = ny * W + nx;
        if (labels[j] >= 0) continue;
        const q = j * 4;
        if (Math.abs(px[q] - px[o]) + Math.abs(px[q + 1] - px[o + 1]) + Math.abs(px[q + 2] - px[o + 2]) > 24) continue;
        labels[j] = id;
        stack.push(j);
      }
    }
  }
  texture.userData.labels = labels;
  return labels;
}

function findPaintSwatch(body) {
  const parts = body.filter((p) => !p.character && p.material && p.material.map);
  if (!parts.length) return null;
  const tex = parts[0].material.map;
  const data = imageData(tex);
  if (!data) return null;
  const W = data.width, H = data.height, px = data.data;
  const labels = swatchLabels(tex, data);
  const votes = new Map();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (const p of parts) {
    const pos = p.g.attributes.position, uv = p.g.attributes.uv;
    if (!uv) continue;
    const idx = p.g.index;
    const n = idx ? idx.count : pos.count;
    for (let i = 0; i < n; i += 3) {
      const i0 = idx ? idx.getX(i) : i, i1 = idx ? idx.getX(i + 1) : i + 1, i2 = idx ? idx.getX(i + 2) : i + 2;
      a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); c.fromBufferAttribute(pos, i2);
      const area = b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
      const u = (uv.getX(i0) + uv.getX(i1) + uv.getX(i2)) / 3;
      const v = (uv.getY(i0) + uv.getY(i1) + uv.getY(i2)) / 3;
      const x = Math.min(W - 1, Math.max(0, Math.floor((u - Math.floor(u)) * W)));
      const yy = tex.flipY ? 1 - (v - Math.floor(v)) : v - Math.floor(v);
      const y = Math.min(H - 1, Math.max(0, Math.floor(yy * H)));
      const o = (y * W + x) * 4;
      const r = px[o], g = px[o + 1], bl = px[o + 2];
      const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl);
      const sat = mx ? (mx - mn) / mx : 0;
      if (mx < 60) continue; // tyres, windows: never the paint
      const key = labels[y * W + x];
      const vv = votes.get(key) || { x, y, w: 0 };
      vv.w += area * (0.15 + sat * sat);
      votes.set(key, vv);
    }
  }
  const ranked = [...votes.entries()].sort((p, q) => q[1].w - p[1].w);
  if (!ranked.length) return null;
  // a swatch as a mask, with its average brightness and colour
  const swatch = (id) => {
    const mask = new Uint8Array(W * H);
    let sum = [0, 0, 0], count = 0;
    for (let i = 0; i < W * H; i++) {
      if (labels[i] !== id) continue;
      mask[i] = 1;
      sum[0] += px[i * 4]; sum[1] += px[i * 4 + 1]; sum[2] += px[i * 4 + 2]; count++;
    }
    const avgL = (0.299 * sum[0] + 0.587 * sum[1] + 0.114 * sum[2]) / count;
    return { mask, avgL, base: new THREE.Color(sum[0] / count / 255, sum[1] / count / 255, sum[2] / count / 255) };
  };
  const main = swatch(ranked[0][0]);
  // the accent: the next biggest swatch that covers a fair part of the body
  const second = ranked.slice(1).find(([, v]) => v.w > ranked[0][1].w * 0.04);
  return { texture: tex, ...main, accent: second ? swatch(second[0]) : null };
}

// Where the race number goes: the highest point near the middle of the roof
// (or the nose of a kart), found by dropping rays onto the body
function findDecalSpot(body, box, kart) {
  const meshes = body.filter((p) => !p.character).map((p) => new THREE.Mesh(p.g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })));
  const rc = new THREE.Raycaster();
  const len = box.max.z - box.min.z;
  const zs = kart ? [box.max.z * 0.5, box.max.z * 0.6, box.max.z * 0.4] : [-0.15, -0.05, 0.05, 0.15].map((f) => (box.min.z + box.max.z) / 2 + f * len);
  let best = null;
  for (const z of zs) {
    rc.set(new THREE.Vector3(0, box.max.y + 5, z), new THREE.Vector3(0, -1, 0));
    const hit = rc.intersectObjects(meshes, false)[0];
    if (hit && (!best || hit.point.y > best.point.y)) best = hit;
  }
  if (!best) return null;
  const n = best.face ? best.face.normal.clone() : new THREE.Vector3(0, 1, 0);
  if (n.y < 0) n.negate();
  if (n.y < 0.5) n.set(0, 1, 0);
  const size = Math.min(1.1, (box.max.x - box.min.x) * (kart ? 0.35 : 0.42));
  return { pos: best.point.clone(), normal: n, size };
}

// A wheel style fitted to one of a car's wheels (same size), mirrored for the
// right-hand side so the rim faces out. Shared between every car that uses it.
const wheelCache = new Map();
export function styledWheel(style, r, width, left) {
  const W = WHEELS[style];
  if (!W) return null;
  const key = style + ':' + r.toFixed(3) + ':' + width.toFixed(3) + ':' + left;
  if (!wheelCache.has(key)) {
    const g = W.g.clone();
    g.scale(width / W.width, r / W.r, r / W.r);
    if (!left) g.rotateY(Math.PI);
    g.userData.shared = true;
    wheelCache.set(key, { g, material: W.material });
  }
  return wheelCache.get(key);
}

const paintCache = new Map();
// A copy of the body texture with the paint swatch in a new colour
export function paintedTexture(template, hex, accentHex = null) {
  const p = template.paint;
  if (!p) return null;
  const key = template.id + hex + (accentHex && p.accent ? accentHex : '');
  if (paintCache.has(key)) return paintCache.get(key);
  const data = imageData(p.texture);
  const W = data.width, H = data.height;
  const out = new ImageData(new Uint8ClampedArray(data.data), W, H);
  const col = new THREE.Color(hex);
  const cr = col.r * 255, cg = col.g * 255, cb = col.b * 255;
  const recolor = (sw, cr, cg, cb) => {
    for (let i = 0; i < W * H; i++) {
      if (!sw.mask[i]) continue;
      const o = i * 4;
      // keep the swatch's light and shade, change its colour
      const l = (0.299 * data.data[o] + 0.587 * data.data[o + 1] + 0.114 * data.data[o + 2]) / Math.max(1, sw.avgL);
      const k = Math.max(0.55, Math.min(1.35, l));
      out.data[o] = Math.min(255, cr * k); out.data[o + 1] = Math.min(255, cg * k); out.data[o + 2] = Math.min(255, cb * k);
    }
  };
  recolor(p, cr, cg, cb);
  if (accentHex && p.accent) {
    const a = new THREE.Color(accentHex);
    recolor(p.accent, a.r * 255, a.g * 255, a.b * 255);
  }
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  cv.getContext('2d').putImageData(out, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = p.texture.flipY;
  t.magFilter = p.texture.magFilter;
  t.minFilter = p.texture.minFilter;
  t.wrapS = p.texture.wrapS; t.wrapT = p.texture.wrapT;
  if (paintCache.size > 120) paintCache.clear();
  paintCache.set(key, t);
  return t;
}
