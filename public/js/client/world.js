// Builds the 3D scene for a track: terrain, road, props, water, sky.
import * as THREE from 'three';
import { smoothstep, rng, lerp, clamp } from '../shared/math.js';

const THEMES = {
  forest: {
    sky: 0x9fd3f0, fog: 0xb8dcef, horizon: 0xe2f1f7,
    grassA: [0x4f9a3c, 0x5fae45, 0x467f34], dirt: 0x8a6a45, rock: 0x7c7f83, sand: 0xc9b27a,
    road: 0x4a4c52, verge: 0x8d7556, water: 0x3f8fbf, foliage: [0x2f6b36, 0x3c7d3f, 0x285c2f], trunk: 0x6b4a2f,
    bush: 0x3f8a3a, sun: 0xfff1d6, hemiSky: 0xcfe8ff, hemiGround: 0x5a7a3a,
  },
  snow: {
    sky: 0xb9d2e8, fog: 0xd6e3ee, horizon: 0xeef4f9,
    grassA: [0xf2f6fa, 0xe4ecf4, 0xd9e4ee], dirt: 0x9aa3ad, rock: 0x6f747c, sand: 0xc7ced6,
    road: 0x50535a, verge: 0xb9c3cc, water: 0x4d7f9e, foliage: [0x2c5a45, 0x356a50, 0x244c3a], trunk: 0x5a4232,
    bush: 0x3d6b54, sun: 0xffffff, hemiSky: 0xdde9f5, hemiGround: 0x9aa8b5,
  },
};

function mat(style, color, extra = {}) {
  if (style === 'detailed') return new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.02, ...extra });
  return new THREE.MeshLambertMaterial({ color, flatShading: true, ...extra });
}

export function buildWorld(track, opts = {}) {
  const style = opts.style || 'lowpoly';
  const quality = opts.quality || 'medium';
  const theme = THEMES[track.theme];
  const R = rng(track.def.seed * 31 + 7);
  const root = new THREE.Group();
  const anim = []; // per-frame callbacks
  const detailed = style === 'detailed';
  const shadows = !!opts.shadows;

  // ---------------------------------------------------------------- sky & light
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(theme.sky);
  const far = quality === 'low' ? 380 : quality === 'high' ? 720 : 540;
  scene.fog = new THREE.Fog(theme.fog, far * 0.35, far);
  scene.add(root);

  const skyGeo = new THREE.SphereGeometry(1500, 24, 12);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(theme.sky).multiplyScalar(0.85) }, bottom: { value: new THREE.Color(theme.horizon) } },
    vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying vec3 vP; void main(){ float h = clamp(vP.y*1.6+0.05,0.0,1.0); gl_FragColor = vec4(mix(bottom, top, h),1.0); }',
  });
  const sky = new THREE.Mesh(skyGeo, skyMat);
  sky.renderOrder = -1;
  scene.add(sky);

  const hemi = new THREE.HemisphereLight(theme.hemiSky, theme.hemiGround, detailed ? 0.75 : 0.9);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(theme.sun, detailed ? 1.9 : 1.5);
  sun.position.set(180, 260, 120);
  if (shadows) {
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const c = sun.shadow.camera;
    c.left = -70; c.right = 70; c.top = 70; c.bottom = -70; c.near = 10; c.far = 600;
    sun.shadow.bias = -0.0006;
  }
  scene.add(sun);
  scene.add(sun.target);

  // ---------------------------------------------------------------- terrain
  const size = 1300;
  const step = quality === 'low' ? 10 : quality === 'high' ? 6 : 8;
  const seg = Math.round(size / step);
  const tGeo = new THREE.PlaneGeometry(size, size, seg, seg);
  tGeo.rotateX(-Math.PI / 2);
  const pos = tGeo.attributes.position;
  const heights = new Float32Array(pos.count);
  const lat = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const q = track.query(x, z);
    const h = track.terrainHeight(x, z, q);
    heights[i] = h;
    lat[i] = Math.abs(q.lateral) - q.halfWidth;
    pos.setY(i, h);
  }
  let terrainGeo = tGeo;
  if (!detailed) terrainGeo = tGeo.toNonIndexed();
  terrainGeo.computeVertexNormals();
  {
    const p = terrainGeo.attributes.position, nrm = terrainGeo.attributes.normal;
    const col = new Float32Array(p.count * 3);
    const c = new THREE.Color();
    const grass = theme.grassA.map((h) => new THREE.Color(h));
    const dirt = new THREE.Color(theme.dirt), rock = new THREE.Color(theme.rock), sand = new THREE.Color(theme.sand);
    for (let i = 0; i < p.count; i += detailed ? 1 : 3) {
      // Flat shading colours per face (use the face centre); smooth mode per vertex.
      const n = detailed ? 1 : 3;
      let x = 0, y = 0, z = 0, ny = 0;
      for (let k = 0; k < n; k++) { x += p.getX(i + k); y += p.getY(i + k); z += p.getZ(i + k); ny += nrm.getY(i + k); }
      x /= n; y /= n; z /= n; ny /= n;
      const v = (Math.sin(x * 0.11) + Math.cos(z * 0.13) + Math.sin((x + z) * 0.05)) / 3;
      c.copy(grass[Math.floor(((v + 1) / 2) * 2.99)]);
      const slope = 1 - ny;
      if (slope > 0.22) c.lerp(rock, smoothstep(0.22, 0.45, slope));
      if (y < track.waterLevel + 1.2) c.lerp(sand, smoothstep(track.waterLevel + 1.2, track.waterLevel - 0.5, y));
      const q = track.query(x, z);
      const edge = Math.abs(q.lateral) - q.halfWidth;
      if (edge < 4 && q.tag !== 'bridge') c.lerp(dirt, smoothstep(4, 1, edge) * 0.8);
      if (track.theme === 'snow' && slope < 0.3 && y > 10) c.lerp(new THREE.Color(0xffffff), 0.4);
      const jitter = (R() - 0.5) * 0.05;
      c.offsetHSL(0, 0, jitter);
      for (let k = 0; k < n; k++) col.set([c.r, c.g, c.b], (i + k) * 3);
    }
    terrainGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  }
  const terrain = new THREE.Mesh(terrainGeo, mat(style, 0xffffff, { vertexColors: true }));
  terrain.receiveShadow = shadows;
  root.add(terrain);

  // ---------------------------------------------------------------- water
  for (const w of track.def.water) {
    let geo;
    if (w.type === 'lake') geo = new THREE.CircleGeometry(1, 48).scale(w.rx * 1.12, w.rz * 1.12, 1);
    else geo = new THREE.PlaneGeometry(w.halfWidth * 2 + 30, 700);
    geo.rotateX(-Math.PI / 2);
    const wm = new THREE.MeshPhongMaterial({ color: theme.water, transparent: true, opacity: 0.86, shininess: 90, specular: 0x99bbdd, flatShading: !detailed });
    const water = new THREE.Mesh(geo, wm);
    if (w.type === 'lake') water.position.set(w.x, w.level, w.z);
    else water.position.set(w.x, w.level, w.zMin + 330);
    root.add(water);
    anim.push((dt, t) => { water.position.y = w.level + Math.sin(t * 0.8) * 0.06; });
  }

  // ---------------------------------------------------------------- road
  const n = track.count;
  {
    const verts = [], uvs = [], idx = [];
    const vVerts = [], vIdx = [];
    let along = 0;
    for (let i = 0; i <= n; i++) {
      const k = i % n;
      const x = track.x[k], z = track.z[k], y = track.y[k] + 0.06, hw = track.w[k];
      const nx = track.tz[k], nz = -track.tx[k];
      verts.push(x + nx * hw, y, z + nz * hw, x - nx * hw, y, z - nz * hw);
      uvs.push(0, along / 8, 1, along / 8);
      along += track.spacing;
      if (i < n) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      // Verges drape on the terrain beside the road (not on bridges/tunnels).
      const tag = track.tag[k];
      for (const side of [1, -1]) {
        const off1 = hw - 0.2, off2 = hw + (tag ? 0.6 : 2.4);
        const x1 = x + nx * off1 * side, z1 = z + nz * off1 * side;
        const x2 = x + nx * off2 * side, z2 = z + nz * off2 * side;
        const y2 = tag ? y - 0.02 : Math.min(track.terrainHeight(x2, z2) + 0.05, y + 0.6);
        vVerts.push(x1, y - 0.01, z1, x2, y2, z2);
      }
      if (i < n) {
        const b = i * 4;
        vIdx.push(b, b + 4, b + 1, b + 1, b + 4, b + 5);           // left
        vIdx.push(b + 2, b + 3, b + 6, b + 3, b + 7, b + 6);       // right
      }
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    rg.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    rg.setIndex(idx);
    rg.computeVertexNormals();
    const road = new THREE.Mesh(rg, roadMaterial(style, theme));
    road.receiveShadow = shadows;
    root.add(road);

    const vg = new THREE.BufferGeometry();
    vg.setAttribute('position', new THREE.Float32BufferAttribute(vVerts, 3));
    vg.setIndex(vIdx);
    vg.computeVertexNormals();
    const verge = new THREE.Mesh(vg, mat(style, theme.verge, { side: THREE.DoubleSide }));
    verge.receiveShadow = shadows;
    root.add(verge);
  }

  // Kerbs on tight corners
  {
    const kerbGeo = new THREE.BoxGeometry(0.9, 0.12, track.spacing * 1.02);
    const red = [], white = [];
    for (let i = 0; i < n; i++) {
      if (Math.abs(track.curv[i]) < 0.02 || track.tag[i]) continue;
      const side = track.curv[i] > 0 ? 1 : -1; // inside of the bend
      for (const s of [side]) {
        const hw = track.w[i] - 0.45;
        const m = new THREE.Matrix4().compose(
          new THREE.Vector3(track.x[i] + track.tz[i] * hw * s, track.y[i] + 0.08, track.z[i] - track.tx[i] * hw * s),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.atan2(track.tx[i], track.tz[i]), 0)),
          new THREE.Vector3(1, 1, 1));
        (Math.floor(i / 2) % 2 ? red : white).push(m);
      }
    }
    for (const [list, color] of [[red, 0xd23b2f], [white, 0xf4f4f4]]) {
      if (!list.length) continue;
      const im = new THREE.InstancedMesh(kerbGeo, mat(style, color), list.length);
      list.forEach((m, i) => im.setMatrixAt(i, m));
      root.add(im);
    }
  }

  // Start / finish
  {
    const p = track.pointAt(0);
    const c = document.createElement('canvas');
    c.width = 256; c.height = 32;
    const g = c.getContext('2d');
    for (let i = 0; i < 16; i++) for (let j = 0; j < 2; j++) { g.fillStyle = (i + j) % 2 ? '#111' : '#fff'; g.fillRect(i * 16, j * 16, 16, 16); }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const line = new THREE.Mesh(new THREE.PlaneGeometry(p.halfWidth * 2, 2), new THREE.MeshBasicMaterial({ map: tex }));
    line.rotation.x = -Math.PI / 2;
    line.rotation.z = p.heading;
    line.position.set(p.x, p.y + 0.09, p.z);
    root.add(line);
    const arch = new THREE.Group();
    const postM = mat(style, 0x2b2f36);
    for (const s of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.6, 7, 0.6), postM);
      post.position.set(s * (p.halfWidth + 1), 3.5, 0);
      arch.add(post);
    }
    const bc = document.createElement('canvas');
    bc.width = 512; bc.height = 64;
    const bg = bc.getContext('2d');
    bg.fillStyle = '#1d6b3a'; bg.fillRect(0, 0, 512, 64);
    bg.fillStyle = '#fff'; bg.font = 'bold 40px system-ui, sans-serif'; bg.textAlign = 'center'; bg.textBaseline = 'middle';
    bg.fillText('PINE RUSH', 256, 34);
    const btex = new THREE.CanvasTexture(bc);
    btex.colorSpace = THREE.SRGBColorSpace;
    const banner = new THREE.Mesh(new THREE.BoxGeometry(p.halfWidth * 2 + 2.6, 1.4, 0.4), [postM, postM, postM, postM, new THREE.MeshBasicMaterial({ map: btex }), new THREE.MeshBasicMaterial({ map: btex })]);
    banner.position.y = 6.6;
    arch.add(banner);
    arch.position.set(p.x, p.y, p.z);
    arch.rotation.y = p.heading;
    root.add(arch);
  }

  // ---------------------------------------------------------------- bridges
  const ranges = (tag) => {
    const out = [];
    let s = -1;
    for (let i = 0; i <= n; i++) {
      const on = i < n && track.tag[i] === tag;
      if (on && s < 0) s = i;
      if (!on && s >= 0) { out.push([s, i - 1]); s = -1; }
    }
    return out;
  };
  for (const [a, b] of ranges('bridge')) buildBridge(a, b);
  for (const [a, b] of ranges('tunnel')) buildTunnel(a, b);

  function buildBridge(a, b) {
    const snow = track.theme === 'snow';
    const deckM = mat(style, snow ? 0x7a5a3e : 0x8b6a48);
    const railM = mat(style, snow ? 0xb83a2e : 0x6b4a2f);
    const pillarM = mat(style, snow ? 0x8a8f98 : 0x5a4030);
    const g = new THREE.Group();
    for (let i = a - 2; i <= b + 2; i++) {
      const k = (i + n) % n;
      const hw = track.w[k];
      const h = Math.atan2(track.tx[k], track.tz[k]);
      const cx = track.x[k], cz = track.z[k], y = track.y[k];
      // Deck slab under the road surface.
      const deck = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 1.2, 0.7, track.spacing * 1.05), deckM);
      deck.position.set(cx, y - 0.3, cz);
      deck.rotation.y = h;
      deck.receiveShadow = shadows;
      g.add(deck);
      // Rails each side.
      for (const s of [-1, 1]) {
        const off = hw + 0.4;
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.25, track.spacing * 1.05), railM);
        rail.position.set(cx + track.tz[k] * off * s, y + 1.05, cz - track.tx[k] * off * s);
        rail.rotation.y = h;
        g.add(rail);
        if (i % 2 === 0) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.1, 0.22), railM);
          post.position.set(rail.position.x, y + 0.5, rail.position.z);
          g.add(post);
        }
      }
      // Supports down to the ground/water every few metres.
      if (!snow && i % 6 === 0) {
        const ground = track.terrainHeight(cx, cz) - 1;
        const hgt = y - ground;
        if (hgt > 1) for (const s of [-1, 1]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.7, hgt, 0.7), pillarM);
          leg.position.set(cx + track.tz[k] * (hw - 0.5) * s, ground + hgt / 2, cz - track.tx[k] * (hw - 0.5) * s);
          g.add(leg);
        }
        const brace = new THREE.Mesh(new THREE.BoxGeometry(hw * 2, 0.4, 0.4), pillarM);
        brace.position.set(cx, y - 2.2, cz);
        brace.rotation.y = h;
        g.add(brace);
      }
    }
    if (snow) {
      // Suspension bridge: two towers, main cables and hangers.
      const towerM = mat(style, 0x8a8f98);
      const towers = [a + Math.round((b - a) * 0.15), a + Math.round((b - a) * 0.85)];
      const tops = [];
      for (const ti of towers) {
        const hw = track.w[ti];
        const h = Math.atan2(track.tx[ti], track.tz[ti]);
        const y = track.y[ti];
        const ground = Math.min(y - 2, track.terrainHeight(track.x[ti], track.z[ti]));
        const hgt = y + 14 - ground;
        for (const s of [-1, 1]) {
          const px = track.x[ti] + track.tz[ti] * (hw + 1.2) * s, pz = track.z[ti] - track.tx[ti] * (hw + 1.2) * s;
          const t = new THREE.Mesh(new THREE.BoxGeometry(1.2, hgt, 1.2), towerM);
          t.position.set(px, ground + hgt / 2, pz);
          t.rotation.y = h;
          g.add(t);
          tops.push({ x: px, y: y + 13.5, z: pz, s, ti });
        }
        const beam = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 3.6, 1, 1.2), towerM);
        beam.position.set(track.x[ti], y + 13.5, track.z[ti]);
        beam.rotation.y = h;
        g.add(beam);
      }
      const cableM = new THREE.MeshBasicMaterial({ color: 0x3a3d44 });
      for (const s of [-1, 1]) {
        const pts = [];
        for (let i = a - 6; i <= b + 6; i++) {
          const k = (i + n) % n;
          const t = (i - towers[0]) / (towers[1] - towers[0]);
          const sag = t >= 0 && t <= 1 ? 13.5 - Math.sin(t * Math.PI) * 11 : 13.5 - Math.min(13, Math.abs(t < 0 ? t : t - 1) * 60);
          const off = track.w[k] + 1.2;
          pts.push(new THREE.Vector3(track.x[k] + track.tz[k] * off * s, track.y[k] + Math.max(1.2, sag), track.z[k] - track.tx[k] * off * s));
          if (i % 3 === 0 && t > 0 && t < 1) {
            const hang = new THREE.Mesh(new THREE.BoxGeometry(0.08, Math.max(0.2, sag - 1.1), 0.08), cableM);
            hang.position.set(pts[pts.length - 1].x, track.y[k] + 1.1 + (sag - 1.1) / 2, pts[pts.length - 1].z);
            g.add(hang);
          }
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, pts.length * 2, 0.18, 5), cableM));
      }
    }
    root.add(g);
  }

  function buildTunnel(a, b) {
    const rockM = mat(style, theme.rock);
    const innerM = mat(style, 0x5d5a55, { side: THREE.DoubleSide });
    const ext = 4;
    const ring = 10;
    const verts = [], idx = [], cover = [], cIdx = [];
    let row = 0;
    for (let i = a - ext; i <= b + ext; i++, row++) {
      const k = (i + n) % n;
      const hw = track.w[k] + 0.6;
      const nx = track.tz[k], nz = -track.tx[k];
      const x = track.x[k], z = track.z[k], y = track.y[k];
      // Arch cross-section: vertical walls then a half-ellipse roof.
      for (let r = 0; r <= ring; r++) {
        let l, h;
        if (r === 0) { l = hw; h = -0.2; }
        else if (r === ring) { l = -hw; h = -0.2; }
        else { const ang = ((r - 1) / (ring - 2)) * Math.PI; l = Math.cos(ang) * hw; h = 4.5 + Math.sin(ang) * 3.5; }
        verts.push(x + nx * l, y + h, z + nz * l);
      }
      if (i < b + ext) {
        const s = row * (ring + 1);
        for (let r = 0; r < ring; r++) idx.push(s + r, s + r + ring + 1, s + r + 1, s + r + 1, s + r + ring + 1, s + r + ring + 2);
      }
      // Roof slab over the trench, reaching out to the surrounding slopes.
      const W = track.w[k] + 9;
      const yl = track.terrainHeight(x + nx * W, z + nz * W) - 0.5;
      const yr = track.terrainHeight(x - nx * W, z - nz * W) - 0.5;
      const top = Math.max(y + 10, Math.min(yl, yr) + 1);
      cover.push(x + nx * W, yl, z + nz * W, x + nx * (hw + 1), top, z + nz * (hw + 1), x - nx * (hw + 1), top, z - nz * (hw + 1), x - nx * W, yr, z - nz * W);
      if (i < b + ext) {
        const s = row * 4;
        for (let r = 0; r < 3; r++) cIdx.push(s + r, s + r + 1, s + r + 4, s + r + 1, s + r + 5, s + r + 4);
      }
    }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    tg.setIndex(idx);
    tg.computeVertexNormals();
    root.add(new THREE.Mesh(tg, innerM));
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.Float32BufferAttribute(cover, 3));
    cg.setIndex(cIdx);
    cg.computeVertexNormals();
    root.add(new THREE.Mesh(cg, mat(style, theme.grassA[1], { side: THREE.DoubleSide })));
    // Ceiling lights
    const lampGeo = new THREE.BoxGeometry(0.5, 0.15, 1.6);
    const lampM = new THREE.MeshBasicMaterial({ color: 0xffd98a });
    for (let i = a; i <= b; i += 6) {
      const k = (i + n) % n;
      const l = new THREE.Mesh(lampGeo, lampM);
      l.position.set(track.x[k], track.y[k] + 7.9, track.z[k]);
      l.rotation.y = Math.atan2(track.tx[k], track.tz[k]);
      root.add(l);
    }
    // Portals: rock faces with an arch-shaped opening.
    for (const [i, dir] of [[a - ext, -1], [b + ext, 1]]) {
      const k = (i + n) % n;
      const hw = track.w[k] + 0.6;
      const W = track.w[k] + 9;
      const shape = new THREE.Shape();
      shape.moveTo(-W, -1); shape.lineTo(W, -1); shape.lineTo(W, 14); shape.lineTo(-W, 14); shape.lineTo(-W, -1);
      const hole = new THREE.Path();
      hole.moveTo(-hw, -0.2); hole.lineTo(hw, -0.2); hole.lineTo(hw, 4.5);
      hole.absellipse(0, 4.5, hw, 3.5, 0, Math.PI, false);
      hole.lineTo(-hw, -0.2);
      shape.holes.push(hole);
      const pg = new THREE.ExtrudeGeometry(shape, { depth: 1.5, bevelEnabled: false });
      const portal = new THREE.Mesh(pg, rockM);
      const h = Math.atan2(track.tx[k], track.tz[k]);
      portal.position.set(track.x[k], track.y[k], track.z[k]);
      portal.rotation.y = h;
      if (dir > 0) portal.position.add(new THREE.Vector3(Math.sin(h), 0, Math.cos(h)).multiplyScalar(-1.5));
      root.add(portal);
      // A timber frame around the opening.
      const frameM = mat(style, 0x6b4a2f);
      const beam = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 1.5, 0.9, 0.8), frameM);
      beam.position.set(0, 8.4, dir > 0 ? 0.5 : 1.9);
      const f = new THREE.Group();
      f.add(beam);
      for (const s of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.8, 8.4, 0.8), frameM);
        post.position.set(s * (hw + 0.35), 4.2, dir > 0 ? 0.5 : 1.9);
        f.add(post);
      }
      f.position.copy(portal.position);
      f.rotation.y = h;
      root.add(f);
    }
  }

  // ---------------------------------------------------------------- trees, rocks, bushes, fences
  const dummy = new THREE.Object3D();
  const trees = track.obstacles.filter((o) => o.type === 'tree' && (quality !== 'low' || !o.far || R() < 0.5));
  {
    const trunkGeo = new THREE.CylinderGeometry(0.25, 0.35, 2.2, 5).translate(0, 1.1, 0);
    const f1 = new THREE.ConeGeometry(2.2, 3.6, 7).translate(0, 3.6, 0);
    const f2 = new THREE.ConeGeometry(1.7, 3.0, 7).translate(0, 5.3, 0);
    const f3 = new THREE.ConeGeometry(1.1, 2.4, 7).translate(0, 6.9, 0);
    const foliageGeo = mergeGeos([f1, f2, f3]);
    const trunk = new THREE.InstancedMesh(trunkGeo, mat(style, theme.trunk), trees.length);
    const fol = new THREE.InstancedMesh(foliageGeo, mat(style, 0xffffff), trees.length);
    const fc = new THREE.Color();
    trees.forEach((o, i) => {
      const y = track.terrainHeight(o.x, o.z) - 0.2;
      dummy.position.set(o.x, y, o.z);
      dummy.rotation.set(0, R() * 6.28, 0);
      dummy.scale.setScalar(o.s * 1.25);
      dummy.updateMatrix();
      trunk.setMatrixAt(i, dummy.matrix);
      fol.setMatrixAt(i, dummy.matrix);
      fc.setHex(theme.foliage[i % theme.foliage.length]);
      if (track.theme === 'snow' && R() < 0.5) fc.lerp(new THREE.Color(0xffffff), 0.35);
      fol.setColorAt(i, fc);
    });
    trunk.castShadow = fol.castShadow = shadows;
    root.add(trunk, fol);
  }
  {
    const rocks = track.obstacles.filter((o) => o.type === 'rock');
    const rg = new THREE.DodecahedronGeometry(1, 0);
    const im = new THREE.InstancedMesh(rg, mat(style, theme.rock), rocks.length);
    rocks.forEach((o, i) => {
      dummy.position.set(o.x, track.terrainHeight(o.x, o.z) + o.r * 0.25, o.z);
      dummy.rotation.set(R() * 3, R() * 3, R() * 3);
      dummy.scale.set(o.r * 1.1, o.r * 0.8, o.r);
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
    });
    im.castShadow = shadows;
    root.add(im);
  }
  // Breakables keep their own instance so they can fly off when hit.
  const breakables = new Map(); // obstacle id -> { mesh, index, base, flying }
  {
    const bushes = track.obstacles.filter((o) => o.type === 'bush');
    const bg = new THREE.IcosahedronGeometry(1.1, 0).scale(1, 0.75, 1).translate(0, 0.5, 0);
    const im = new THREE.InstancedMesh(bg, mat(style, theme.bush), bushes.length);
    bushes.forEach((o, i) => {
      dummy.position.set(o.x, track.terrainHeight(o.x, o.z) - 0.15, o.z);
      dummy.rotation.set(0, R() * 6, 0);
      dummy.scale.setScalar(0.8 + R() * 0.5);
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
      breakables.set(o.id, { mesh: im, index: i, base: dummy.matrix.clone() });
    });
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    root.add(im);
    const fences = track.obstacles.filter((o) => o.type === 'fence');
    const post = new THREE.BoxGeometry(0.18, 1.7, 0.18);
    const parts = [
      post.clone().translate(0, 0.55, -1.9), post.clone().translate(0, 0.55, 0),
      new THREE.BoxGeometry(0.1, 0.18, 4).translate(0, 0.95, -0.95), new THREE.BoxGeometry(0.1, 0.18, 4).translate(0, 0.45, -0.95),
    ];
    const fg = mergeGeos(parts);
    const fm = new THREE.InstancedMesh(fg, mat(style, track.theme === 'snow' ? 0x8a5a3a : 0xc9b18a), fences.length);
    fences.forEach((o, i) => {
      // Posts are sunk 0.3m into the ground at their own spot so nothing floats.
      dummy.position.set(o.x, track.terrainHeight(o.x, o.z) - 0.3, o.z);
      dummy.rotation.set(0, o.heading, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      fm.setMatrixAt(i, dummy.matrix);
      breakables.set(o.id, { mesh: fm, index: i, base: dummy.matrix.clone() });
    });
    fm.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    root.add(fm);
  }
  const flying = [];
  function breakObstacle(id, carHeading = 0, speed = 20) {
    const b = breakables.get(id);
    if (!b || b.broken) return;
    b.broken = true;
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    b.base.decompose(p, q, s);
    flying.push({ b, p, q, s, v: new THREE.Vector3(Math.sin(carHeading) * speed * 0.5 + (Math.random() - 0.5) * 4, 5 + Math.random() * 3, Math.cos(carHeading) * speed * 0.5 + (Math.random() - 0.5) * 4), spin: new THREE.Vector3(Math.random() * 6, Math.random() * 6, Math.random() * 6), t: 0 });
  }
  function resetBreakables() {
    for (const b of breakables.values()) { b.broken = false; b.mesh.setMatrixAt(b.index, b.base); b.mesh.instanceMatrix.needsUpdate = true; }
    flying.length = 0;
  }
  const euler = new THREE.Euler(), mtx = new THREE.Matrix4(), dq = new THREE.Quaternion();
  anim.push((dt) => {
    for (let i = flying.length - 1; i >= 0; i--) {
      const f = flying[i];
      f.t += dt;
      f.v.y -= 20 * dt;
      f.p.addScaledVector(f.v, dt);
      euler.set(f.spin.x * dt, f.spin.y * dt, f.spin.z * dt);
      f.q.multiply(dq.setFromEuler(euler));
      const s = f.t > 1.2 ? Math.max(0.001, 1 - (f.t - 1.2) * 2) : 1;
      mtx.compose(f.p, f.q, f.s.clone().multiplyScalar(s));
      f.b.mesh.setMatrixAt(f.b.index, mtx);
      f.b.mesh.instanceMatrix.needsUpdate = true;
      if (f.t > 1.7) flying.splice(i, 1);
    }
  });

  // ---------------------------------------------------------------- swaying grass / falling snow
  if (track.theme === 'forest') {
    const count = quality === 'low' ? 2500 : quality === 'high' ? 9000 : 5000;
    const blade = new THREE.ConeGeometry(0.1, 0.65, 3).translate(0, 0.32, 0);
    const tuft = mergeGeos([blade, blade.clone().rotateZ(0.35).translate(0.12, 0, 0), blade.clone().rotateZ(-0.35).translate(-0.12, 0, 0.05)]);
    const gm = new THREE.MeshLambertMaterial({ color: 0x6fbd4c });
    const uTime = { value: 0 };
    gm.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = uTime;
      sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 wp = instanceMatrix * vec4(0.0,0.0,0.0,1.0);
        float sway = sin(uTime*1.9 + wp.x*0.21 + wp.z*0.17) * 0.22 + sin(uTime*3.1 + wp.z*0.4)*0.06;
        transformed.x += sway * position.y;
        transformed.z += sway * 0.6 * position.y;`);
    };
    const im = new THREE.InstancedMesh(tuft, gm, count);
    const c = new THREE.Color();
    let placed = 0;
    for (let t = 0; t < count * 3 && placed < count; t++) {
      const i = Math.floor(R() * n);
      const side = R() < 0.5 ? -1 : 1;
      const off = track.w[i] + 2.5 + R() * 30;
      const x = track.x[i] + track.tz[i] * off * side + (R() - 0.5) * 4;
      const z = track.z[i] - track.tx[i] * off * side + (R() - 0.5) * 4;
      const q = track.query(x, z, i);
      if (Math.abs(q.lateral) < q.halfWidth + 2.2 || q.tag) continue;
      const y = track.terrainHeight(x, z, q);
      if (y < track.waterLevel + 0.6) continue;
      dummy.position.set(x, y - 0.05, z);
      dummy.rotation.set(0, R() * 6, 0);
      dummy.scale.setScalar(0.7 + R() * 0.8);
      dummy.updateMatrix();
      im.setMatrixAt(placed, dummy.matrix);
      c.setHSL(0.26 + R() * 0.05, 0.45, 0.42 + R() * 0.12);
      im.setColorAt(placed, c);
      placed++;
    }
    im.count = placed;
    root.add(im);
    anim.push((dt, t) => { uTime.value = t; });
  } else {
    const count = quality === 'low' ? 800 : 2000;
    const g = new THREE.BufferGeometry();
    const p = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) { p[i * 3] = (R() - 0.5) * 120; p[i * 3 + 1] = R() * 40; p[i * 3 + 2] = (R() - 0.5) * 120; }
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    const dot = document.createElement('canvas');
    dot.width = dot.height = 32;
    const dg = dot.getContext('2d');
    const rg = dg.createRadialGradient(16, 16, 0, 16, 16, 16);
    rg.addColorStop(0, 'rgba(255,255,255,1)'); rg.addColorStop(0.6, 'rgba(255,255,255,0.8)'); rg.addColorStop(1, 'rgba(255,255,255,0)');
    dg.fillStyle = rg; dg.fillRect(0, 0, 32, 32);
    const snow = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 0.22, map: new THREE.CanvasTexture(dot), transparent: true, depthWrite: false, opacity: 0.9 }));
    snow.frustumCulled = false;
    scene.add(snow);
    anim.push((dt, t, cam) => {
      const a = g.attributes.position;
      for (let i = 0; i < count; i++) {
        let y = a.getY(i) - dt * 3;
        if (y < 0) y += 40;
        a.setY(i, y);
        a.setX(i, a.getX(i) + Math.sin(t + i) * dt * 0.5);
      }
      a.needsUpdate = true;
      if (cam) snow.position.set(Math.round(cam.position.x / 40) * 40, cam.position.y - 15, Math.round(cam.position.z / 40) * 40);
    });
  }

  // ---------------------------------------------------------------- item boxes & boost pads
  const boxGroup = new THREE.Group();
  const boxMeshes = [];
  {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const grd = g.createLinearGradient(0, 0, 64, 64);
    grd.addColorStop(0, '#ff6ad5'); grd.addColorStop(0.5, '#ffd84a'); grd.addColorStop(1, '#4ad7ff');
    g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
    g.fillStyle = 'rgba(255,255,255,0.9)'; g.font = 'bold 46px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('?', 32, 35);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const boxM = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.9 });
    const beamM = new THREE.MeshBasicMaterial({ color: 0xfff2a8, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false });
    const boxGeo = new THREE.BoxGeometry(1.3, 1.3, 1.3);
    const beamGeo = new THREE.CylinderGeometry(0.35, 0.6, 14, 8, 1, true).translate(0, 7, 0);
    for (const b of track.itemBoxes) {
      const m = new THREE.Mesh(boxGeo, boxM);
      m.position.set(b.x, b.y, b.z);
      const beam = new THREE.Mesh(beamGeo, beamM);
      beam.position.set(b.x, b.y - 1.2, b.z);
      boxGroup.add(m, beam);
      boxMeshes.push({ box: m, beam, data: b });
    }
    root.add(boxGroup);
    anim.push((dt, t) => {
      for (const bm of boxMeshes) {
        bm.box.rotation.set(t * 0.9, t * 1.3, 0);
        bm.box.position.y = bm.data.y + Math.sin(t * 2 + bm.data.id) * 0.15;
        bm.box.visible = bm.beam.visible = bm.data.active;
        if (!bm.data.active) continue;
        bm.beam.material.opacity = 0.18 + Math.sin(t * 3) * 0.06;
      }
    });
  }
  {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#3b2a1a'; g.fillRect(0, 0, 64, 128);
    g.fillStyle = '#ff8a1f';
    for (let k = 0; k < 2; k++) {
      const y = k * 64 + 52;
      g.beginPath(); g.moveTo(8, y); g.lineTo(32, y - 36); g.lineTo(56, y); g.lineTo(44, y); g.lineTo(32, y - 18); g.lineTo(20, y); g.closePath(); g.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1, 2);
    tex.colorSpace = THREE.SRGBColorSpace;
    const padM = new THREE.MeshBasicMaterial({ map: tex });
    for (const p of track.boostPads) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(p.halfWidth * 2, p.len), padM);
      m.rotation.x = -Math.PI / 2;
      // After lying flat, the texture's 'up' points to -z; turn it to face along the road.
      m.rotation.z = p.heading + Math.PI;
      m.position.set(p.x, p.y + 0.1, p.z);
      root.add(m);
    }
    anim.push((dt, t) => { tex.offset.y = -t * 1.6; });
  }

  function update(dt, t, cam, focus) {
    for (const f of anim) f(dt, t, cam);
    if (shadows && focus) {
      sun.position.set(focus.x + 120, focus.y + 200, focus.z + 80);
      sun.target.position.set(focus.x, focus.y, focus.z);
    }
    if (cam) sky.position.copy(cam.position);
  }

  return { scene, root, update, breakObstacle, resetBreakables, boxMeshes };
}

function roadMaterial(style, theme) {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#' + new THREE.Color(theme.road).getHexString();
  g.fillRect(0, 0, 128, 256);
  // Speckle
  for (let i = 0; i < 900; i++) {
    const v = 60 + Math.random() * 40;
    g.fillStyle = `rgba(${v},${v},${v + 5},0.35)`;
    g.fillRect(Math.random() * 128, Math.random() * 256, 1.5, 1.5);
  }
  g.fillStyle = '#e9e9e9';
  g.fillRect(3, 0, 4, 256);
  g.fillRect(121, 0, 4, 256);
  g.fillStyle = '#f2d14b';
  g.fillRect(62, 20, 4, 90);
  g.fillRect(62, 148, 4, 90);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  if (style === 'detailed') return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 });
  return new THREE.MeshLambertMaterial({ map: tex });
}

/** Merge non-indexed copies of simple geometries (positions + normals). */
export function mergeGeos(list) {
  const geos = list.map((g) => (g.index ? g.toNonIndexed() : g));
  let total = 0;
  for (const g of geos) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3);
  let o = 0;
  for (const g of geos) {
    if (!g.attributes.normal) g.computeVertexNormals();
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    o += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  return out;
}
