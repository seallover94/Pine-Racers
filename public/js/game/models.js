// Low-poly car models (the original blocky look), item models and name tags.
import * as THREE from 'three';
import { TEMPLATES, paintedTexture, styledWheel } from './carmodels.js';

// ---------- shared materials ----------
const M = {
  glass: new THREE.MeshStandardMaterial({ color: '#1c3346', metalness: 0.7, roughness: 0.08, flatShading: true }),
  dark: new THREE.MeshStandardMaterial({ color: '#232427', roughness: 0.7, flatShading: true }),
  black: new THREE.MeshStandardMaterial({ color: '#141414', roughness: 0.55, flatShading: true }),
  tire: new THREE.MeshStandardMaterial({ color: '#1b1b1d', roughness: 0.95, flatShading: true }),
  hub: new THREE.MeshStandardMaterial({ color: '#c9ccd2', metalness: 0.85, roughness: 0.3, flatShading: true }),
  chrome: new THREE.MeshStandardMaterial({ color: '#e1e4ea', metalness: 1, roughness: 0.25, flatShading: true }),
  head: new THREE.MeshStandardMaterial({ color: '#fffbe8', emissive: '#fff3c4', emissiveIntensity: 1.6 }),
  tail: new THREE.MeshStandardMaterial({ color: '#ff3326', emissive: '#ff1a0d', emissiveIntensity: 1.4 }),
  amber: new THREE.MeshStandardMaterial({ color: '#ffb347', emissive: '#ff9a1a', emissiveIntensity: 1.2 }),
  seat: new THREE.MeshStandardMaterial({ color: '#3b2f2a', roughness: 0.9, flatShading: true }),
  bed: new THREE.MeshStandardMaterial({ color: '#3a3a3d', roughness: 0.95, flatShading: true }),
  helmet: new THREE.MeshStandardMaterial({ color: '#f4f4f4', roughness: 0.3, metalness: 0.1, flatShading: true }),
  engine: new THREE.MeshStandardMaterial({ color: '#6c6f75', metalness: 0.6, roughness: 0.45, flatShading: true }),
};

function paintMaterial(hex) {
  return new THREE.MeshStandardMaterial({ color: hex, metalness: 0.25, roughness: 0.35, flatShading: true });
}

// Extrude a side silhouette ([z, y] points) across the car's width (x)
function sideExtrude(pts, width, bevel = 0.05) {
  const shape = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)));
  const depth = Math.max(0.01, width - 2 * bevel);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1, steps: 1, curveSegments: 1,
  });
  geo.translate(0, 0, -depth / 2);
  geo.rotateY(-Math.PI / 2);
  return geo;
}

function box(w, h, d, mat, x, y, z) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

function tube(a, b, r, mat) {
  const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
  const len = va.distanceTo(vb);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 6), mat);
  m.position.copy(va).add(vb).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize());
  return m;
}

function makeWheel(r, w, chunky = false) {
  const g = new THREE.Group();
  const tire = new THREE.Mesh(new THREE.CylinderGeometry(r, r, w, chunky ? 10 : 14), M.tire);
  tire.rotation.z = Math.PI / 2;
  g.add(tire);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.55, r * 0.55, w + 0.04, 6), M.hub);
  hub.rotation.z = Math.PI / 2;
  g.add(hub);
  if (chunky) {
    for (let i = 0; i < 8; i++) {
      const t = new THREE.Mesh(new THREE.BoxGeometry(w * 1.02, 0.12, 0.16), M.tire);
      const a = (i / 8) * Math.PI * 2;
      t.position.set(0, Math.cos(a) * r, Math.sin(a) * r);
      t.rotation.x = -a;
      g.add(t);
    }
  } else {
    g.add(new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, r * 0.9, 0.1), M.dark));
  }
  return g;
}

// ---------- the four cars ----------
const BUILDERS = {
  sports(paint, add) {
    add(sideExtrude([[-2.15, 0.32], [2.1, 0.32], [2.22, 0.5], [2.18, 0.72], [1.95, 0.84], [0.85, 0.98], [-1.2, 1.0], [-1.95, 0.98], [-2.2, 0.86], [-2.24, 0.5]], 2.0, 0.07), paint);
    add(sideExtrude([[0.95, 0.94], [0.3, 1.4], [-0.95, 1.42], [-1.9, 1.0], [-1.9, 0.94]], 1.74, 0.03), M.glass);
    add(sideExtrude([[0.34, 1.38], [-0.96, 1.4], [-1.0, 1.5], [0.26, 1.48]], 1.78, 0.03), paint);
    add(box(1.98, 0.08, 0.36, paint, 0, 1.16, -2.0));
    add(box(0.08, 0.16, 0.2, M.dark, 0.7, 1.05, -2.0));
    add(box(0.08, 0.16, 0.2, M.dark, -0.7, 1.05, -2.0));
    add(box(1.1, 0.22, 0.1, M.black, 0, 0.5, 2.24));
    add(box(0.5, 0.12, 0.08, M.head, 0.62, 0.72, 2.16));
    add(box(0.5, 0.12, 0.08, M.head, -0.62, 0.72, 2.16));
    add(box(0.45, 0.12, 0.08, M.tail, 0.66, 0.82, -2.26));
    add(box(0.45, 0.12, 0.08, M.tail, -0.66, 0.82, -2.26));
    add(box(2.06, 0.12, 2.6, M.dark, 0, 0.36, 0));
    add(box(0.18, 0.1, 0.12, paint, 1.0, 1.05, 0.85));
    add(box(0.18, 0.1, 0.12, paint, -1.0, 1.05, 0.85));
    return {
      wheels: [[0.98, 0.42, 1.38, 0.42, true], [-0.98, 0.42, 1.38, 0.42, true], [0.98, 0.42, -1.38, 0.42, false], [-0.98, 0.42, -1.38, 0.42, false]],
      exhaust: [0.5, 0.42, -2.25], wheelW: 0.36,
    };
  },
  pickup(paint, add) {
    add(sideExtrude([[-2.25, 0.4], [2.2, 0.4], [2.3, 0.72], [2.2, 1.06], [0.95, 1.12], [-0.45, 1.12], [-0.45, 0.82], [-2.25, 0.82]], 2.1, 0.07), paint);
    add(sideExtrude([[0.95, 1.1], [0.62, 1.76], [-0.38, 1.76], [-0.45, 1.1]], 1.9, 0.03), M.glass);
    add(sideExtrude([[0.66, 1.74], [-0.42, 1.74], [-0.44, 1.86], [0.6, 1.86]], 1.96, 0.03), paint);
    add(box(0.14, 0.36, 1.8, paint, 1.0, 0.98, -1.35));
    add(box(0.14, 0.36, 1.8, paint, -1.0, 0.98, -1.35));
    add(box(2.12, 0.36, 0.14, paint, 0, 0.98, -2.2));
    add(box(1.88, 0.06, 1.75, M.bed, 0, 0.84, -1.35));
    add(box(2.2, 0.26, 0.22, M.chrome, 0, 0.5, 2.27));
    add(box(2.2, 0.22, 0.2, M.chrome, 0, 0.5, -2.3));
    add(box(1.2, 0.3, 0.08, M.black, 0, 0.84, 2.25));
    add(box(0.42, 0.22, 0.08, M.head, 0.76, 0.86, 2.24));
    add(box(0.42, 0.22, 0.08, M.head, -0.76, 0.86, 2.24));
    add(box(0.22, 0.3, 0.08, M.tail, 0.9, 0.86, -2.29));
    add(box(0.22, 0.3, 0.08, M.tail, -0.9, 0.86, -2.29));
    add(box(1.1, 0.12, 0.2, M.amber, 0, 1.93, 0.2));
    add(box(0.2, 0.14, 0.14, paint, 1.06, 1.25, 0.82));
    add(box(0.2, 0.14, 0.14, paint, -1.06, 1.25, 0.82));
    return {
      wheels: [[1.02, 0.5, 1.4, 0.5, true], [-1.02, 0.5, 1.4, 0.5, true], [1.02, 0.5, -1.45, 0.5, false], [-1.02, 0.5, -1.45, 0.5, false]],
      exhaust: [0.65, 0.45, -2.3], wheelW: 0.44, chunky: true,
    };
  },
  wedge(paint, add) {
    add(sideExtrude([[-2.2, 0.34], [2.25, 0.34], [2.34, 0.5], [2.22, 0.62], [0.95, 0.9], [-2.1, 1.02], [-2.26, 0.9]], 2.06, 0.07), paint);
    add(sideExtrude([[0.98, 0.88], [-0.05, 1.36], [-1.3, 1.36], [-2.05, 1.02], [-2.0, 0.98]], 1.84, 0.03), M.glass);
    add(sideExtrude([[-0.05, 1.34], [-1.3, 1.34], [-1.34, 1.44], [-0.1, 1.44]], 1.88, 0.03), M.black);
    for (let i = 0; i < 5; i++) add(box(1.7, 0.04, 0.08, M.black, 0, 1.2 - i * 0.04, -1.45 - i * 0.12));
    add(box(1.9, 0.1, 0.08, M.tail, 0, 0.82, -2.3));
    add(box(0.55, 0.08, 0.06, M.head, 0.62, 0.56, 2.3));
    add(box(0.55, 0.08, 0.06, M.head, -0.62, 0.56, 2.3));
    add(box(2.08, 0.1, 2.8, M.dark, 0, 0.38, 0));
    const p1 = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.5, 8), M.chrome);
    p1.rotation.x = Math.PI / 2; p1.position.set(0.55, 0.42, -2.35); add(p1);
    const p2 = p1.clone(); p2.position.x = -0.55; add(p2);
    return {
      wheels: [[0.99, 0.43, 1.42, 0.43, true], [-0.99, 0.43, 1.42, 0.43, true], [0.99, 0.45, -1.4, 0.45, false], [-0.99, 0.45, -1.4, 0.45, false]],
      exhaust: [0.55, 0.42, -2.55], wheelW: 0.38,
    };
  },
  buggy(paint, add, shirt) {
    add(sideExtrude([[-1.7, 0.42], [1.75, 0.42], [2.05, 0.6], [1.7, 0.82], [0.6, 0.86], [-1.2, 0.86], [-1.75, 0.72]], 1.6, 0.06), paint);
    add(sideExtrude([[1.95, 0.6], [2.2, 0.55], [2.25, 0.68], [1.75, 0.84]], 1.3, 0.03), M.dark);
    const c = M.dark;
    for (const s of [-1, 1]) {
      add(tube([s * 0.7, 0.86, -0.55], [s * 0.55, 1.85, -0.45], 0.06, c));
      add(tube([s * 0.55, 1.85, -0.45], [s * 0.55, 1.75, 0.35], 0.06, c));
      add(tube([s * 0.55, 1.75, 0.35], [s * 0.72, 0.86, 0.95], 0.06, c));
      add(tube([s * 0.55, 1.85, -0.45], [s * 0.6, 0.86, -1.2], 0.05, c));
    }
    add(tube([-0.55, 1.85, -0.45], [0.55, 1.85, -0.45], 0.06, c));
    add(tube([-0.55, 1.75, 0.35], [0.55, 1.75, 0.35], 0.06, c));
    add(box(0.8, 0.12, 0.7, M.seat, 0, 0.92, -0.35));
    add(box(0.8, 0.8, 0.14, M.seat, 0, 1.25, -0.72));
    add(box(0.78, 0.62, 0.48, shirt, 0, 1.25, -0.38));
    const helmet = new THREE.Mesh(new THREE.IcosahedronGeometry(0.33, 1), M.helmet);
    helmet.position.set(0, 1.78, -0.3); add(helmet);
    add(box(0.5, 0.14, 0.12, M.black, 0, 1.78, -0.02));
    add(box(0.12, 0.14, 0.3, paint, 0, 2.05, -0.32));
    add(box(0.9, 0.45, 0.6, M.engine, 0, 1.0, -1.35));
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.6, 8), M.chrome);
    pipe.rotation.x = 1.2; pipe.position.set(0.35, 1.1, -1.75); add(pipe);
    const pipe2 = pipe.clone(); pipe2.position.x = -0.35; add(pipe2);
    add(box(0.32, 0.12, 0.08, M.head, 0.4, 0.66, 2.14));
    add(box(0.32, 0.12, 0.08, M.head, -0.4, 0.66, 2.14));
    add(box(0.3, 0.1, 0.06, M.tail, 0.55, 0.7, -1.78));
    add(box(0.3, 0.1, 0.06, M.tail, -0.55, 0.7, -1.78));
    for (const s of [-1, 1]) {
      add(tube([s * 0.6, 0.55, 1.3], [s * 1.0, 0.45, 1.35], 0.05, M.dark));
      add(tube([s * 0.6, 0.6, -1.25], [s * 1.0, 0.55, -1.25], 0.05, M.dark));
    }
    return {
      wheels: [[1.02, 0.45, 1.35, 0.45, true], [-1.02, 0.45, 1.35, 0.45, true], [1.06, 0.56, -1.25, 0.56, false], [-1.06, 0.56, -1.25, 0.56, false]],
      exhaust: [0.35, 1.25, -2.0], wheelW: 0.46, chunky: true,
    };
  },
};

// Camera spots for the hood and cockpit views (x = left, y = up, z = forward)
export const CAM_SPOTS = {
  sports: { hood: [0, 1.3, 0.6], cockpit: [0.38, 1.17, -0.28], dash: 0.55 },
  pickup: { hood: [0, 1.6, 0.9], cockpit: [0.42, 1.55, 0.05], dash: 0.85 },
  wedge: { hood: [0, 1.22, 0.7], cockpit: [0.4, 1.1, -0.45], dash: 0.5 },
  buggy: { hood: [0, 1.45, 0.95], cockpit: [0, 1.8, -0.3], dash: 0.6 },
};

// Flame colours: item / pad boosts, then mini-turbo levels 1..3
const FLAME_COLORS = ['#b0b0b0', '#8fc4ff', '#ffb25a', '#e092ff'];

let flameTex = null;
function getFlameTex() {
  if (flameTex) return flameTex;
  const cv = document.createElement('canvas');
  cv.width = 64; cv.height = 128;
  const ctx = cv.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 128);
  g.addColorStop(0, 'rgba(255,240,200,0.9)');
  g.addColorStop(0.2, 'rgba(255,190,80,0.75)');
  g.addColorStop(0.55, 'rgba(255,100,20,0.45)');
  g.addColorStop(1, 'rgba(255,60,0,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(32, 128); ctx.quadraticCurveTo(0, 40, 32, 0); ctx.quadraticCurveTo(64, 40, 32, 128);
  ctx.fill();
  flameTex = new THREE.CanvasTexture(cv);
  flameTex.colorSpace = THREE.SRGBColorSpace;
  return flameTex;
}

export class KartModel {
  // style: { accent: '#rrggbb' | null, wheels: 'stock' | 'classic' | 'racing' | 'dark' | 'chunky', number: 0..99 }
  constructor(carId, color, { name = null, nameColor = '#3a2a1a', style = null } = {}) {
    this.style = { accent: null, wheels: 'stock', number: 0, ...(style || {}) };
    this.color = color;
    const tpl = TEMPLATES[carId];
    this.carId = tpl || BUILDERS[carId] ? carId : 'sports';
    this.tpl = tpl || null;
    this.root = new THREE.Group();
    this.body = new THREE.Group();
    this.chassis = new THREE.Group();
    this.root.add(this.body);
    this.body.add(this.chassis);
    this.paint = paintMaterial(color);
    this.shirt = new THREE.MeshStandardMaterial({ color: new THREE.Color(color).offsetHSL(0.5, 0, 0), roughness: 0.8, flatShading: true });
    const add = (obj) => { obj.castShadow = true; obj.receiveShadow = true; this.chassis.add(obj); return obj; };
    const addMesh = (g, mat) => (g.isObject3D ? add(g) : add(new THREE.Mesh(g, mat)));
    if (tpl) {
      // a loaded model (Kenney / Quaternius): body parts with this car's paint
      this.bodyMats = [];
      this.characters = [];
      for (const p of tpl.body) {
        let m = p.material;
        if (!p.character && tpl.paint && m.map === tpl.paint.texture) {
          m = m.clone();
          m.map = paintedTexture(tpl, color, this.style.accent) || m.map;
          this.bodyMats.push(m);
        }
        const mesh = add(new THREE.Mesh(p.g, m));
        if (p.character) this.characters.push(mesh);
      }
      const ws = tpl.canRestyleWheels && this.style.wheels !== 'stock' ? this.style.wheels : null;
      this.wheels = tpl.wheels.map((w) => {
        const sw = ws ? styledWheel(ws, w.r, w.width, w.pos.x > 0) : null;
        if (sw) w = { ...w, g: sw.g, material: sw.material };
        const holder = new THREE.Group();
        holder.position.copy(w.pos);
        const mesh = new THREE.Mesh(w.g, w.material);
        mesh.castShadow = true;
        holder.add(mesh);
        this.root.add(holder); // wheels stay on the ground while the body leans
        return { holder, wheel: mesh, r: w.r, front: w.front };
      });
      this.exhaust = tpl.exhaust.clone();
      this.rearL = tpl.rearL.clone();
      this.rearR = tpl.rearR.clone();
    } else {
      const spec = BUILDERS[this.carId](this.paint, addMesh, this.shirt);
      this.wheels = spec.wheels.map(([x, y, z, r, front]) => {
        const holder = new THREE.Group();
        holder.position.set(x, y, z);
        const w = makeWheel(r, spec.wheelW, spec.chunky);
        w.traverse((o) => { o.castShadow = true; });
        holder.add(w);
        this.root.add(holder); // wheels stay on the ground while the body leans
        return { holder, wheel: w, r, front };
      });
      this.exhaust = new THREE.Vector3(...spec.exhaust);
      this.rearL = new THREE.Vector3(spec.wheels[2][0], 0.05, spec.wheels[2][2]);
      this.rearR = new THREE.Vector3(spec.wheels[3][0], 0.05, spec.wheels[3][2]);
    }

    if (tpl && tpl.decal && this.style.number > 0) this.addNumber(tpl.decal, this.style.number);

    const fmat = new THREE.MeshBasicMaterial({ map: getFlameTex(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, color: FLAME_COLORS[0] });
    this.flameMat = fmat;
    this.flame = new THREE.Group();
    for (let i = 0; i < 2; i++) {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 1.15), fmat);
      if (i === 1) p.rotation.order = 'ZXY';
      p.rotation.set(Math.PI / 2, 0, i ? Math.PI / 2 : 0);
      p.position.z = -0.5;
      this.flame.add(p);
    }
    this.flame.position.copy(this.exhaust);
    this.flame.visible = false;
    this.body.add(this.flame);

    this.shield = new THREE.Group();
    const bubble = new THREE.Mesh(
      new THREE.IcosahedronGeometry(2.7, 1),
      new THREE.MeshStandardMaterial({ color: '#c08a4f', emissive: '#8a5a2a', emissiveIntensity: 0.5, transparent: true, opacity: 0.28, flatShading: true, depthWrite: false }),
    );
    bubble.position.y = 0.9;
    this.shield.add(bubble);
    const barkMat = new THREE.MeshStandardMaterial({ color: '#7a4c2a', flatShading: true, roughness: 0.9 });
    this.barks = [];
    for (let i = 0; i < 6; i++) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.5, 0.18), barkMat);
      this.shield.add(b);
      this.barks.push(b);
    }
    this.shield.visible = false;
    this.root.add(this.shield);

    if (name) {
      this.tag = makeNameTag(name, nameColor);
      this.tag.position.y = 3.2;
      this.root.add(this.tag);
    }
    this.vis = { spin: 0, roll: 0, pitch: 0, steer: 0, gp: 0, gr: 0, bounce: 0, bounceV: 0, yawOff: 0, hopY: 0, hopV: 0 };
    this.view = 'chase';
  }

  // Where the hood and cockpit cameras sit for this car
  camSpots() { return (this.tpl && this.tpl.cam) || CAM_SPOTS[this.carId] || CAM_SPOTS.sports; }

  // A race number in a white disc on the roof (or a kart's nose)
  addNumber(spot, num) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(64, 64, 60, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 7; ctx.strokeStyle = '#151515'; ctx.stroke();
    ctx.fillStyle = '#151515';
    ctx.font = 'bold 74px "Barlow Condensed", Arial, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(num), 64, 70);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.numberMat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -4 });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(spot.size, spot.size), this.numberMat);
    m.position.copy(spot.pos).addScaledVector(spot.normal, 0.02);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), spot.normal);
    m.rotateZ(Math.PI); // read the right way round from behind the car
    this.chassis.add(m);
  }

  // A little hop when a drift starts
  hop(strength = 1) { if (this.vis.hopY <= 0.01) this.vis.hopV = 3.4 * strength; }

  // Exhaust flame colour: 0 = item/pad boost, 1..3 = mini-turbo level
  setFlame(level) { this.flameMat.color.set(FLAME_COLORS[level] || FLAME_COLORS[0]); }

  // 'chase' | 'hood' | 'cockpit': inside the car we hide the body and show a dashboard
  setView(view) {
    if (view === this.view) return;
    this.view = view;
    if (this.tpl && this.tpl.kart) {
      for (const m of this.characters) m.visible = view !== 'cockpit';
      return;
    }
    if (view === 'cockpit' && !this.cockpit) this.cockpit = makeCockpit(this.camSpots(), this.carId, this.paint);
    if (this.cockpit) {
      if (view === 'cockpit') this.body.add(this.cockpit.group); else this.body.remove(this.cockpit.group);
    }
    this.chassis.visible = view !== 'cockpit';
    for (const w of this.wheels) w.holder.visible = view !== 'cockpit';
  }

  setColor(hex, accent = this.style.accent) {
    this.color = hex;
    this.style.accent = accent;
    if (this.tpl) {
      const t = paintedTexture(this.tpl, hex, accent);
      if (t) for (const m of this.bodyMats) m.map = t;
    }
    this.paint.color.set(hex);
    this.shirt.color.set(hex).offsetHSL(0.5, 0, 0);
  }

  // s: { x, y, z, yaw, speed, steer, boost, spin, air, shield, vy, ax, ay, groundPitch, groundRoll }
  update(s, dt, time) {
    const v = this.vis;
    if (this.cockpit && this.view === 'cockpit') {
      this.cockpit.wheel.rotation.z = (s.steer || 0) * 1.6;
      if (s.rpm != null) this.cockpit.needle.rotation.z = 2.2 - s.rpm * 4.4;
    }
    // the whole kart hops off the ground for a moment when a drift starts
    if (v.hopV || v.hopY > 0) {
      v.hopY += v.hopV * dt; v.hopV -= 26 * dt;
      if (v.hopY <= 0) { v.hopY = 0; v.hopV = 0; }
    }
    this.root.position.set(s.x, s.y + v.hopY, s.z);
    if (s.spin) v.spin += dt * 10;
    else v.spin += (Math.round(v.spin / (Math.PI * 2)) * Math.PI * 2 - v.spin) * Math.min(1, dt * 6);
    this.root.rotation.order = 'YXZ';
    // in a drift the nose swings a little further in than the physics angle
    v.yawOff += ((s.drift ? s.drift * -0.12 : 0) - v.yawOff) * Math.min(1, dt * 7);
    v.gp += ((s.groundPitch || 0) - v.gp) * Math.min(1, dt * 8);
    v.gr += ((s.groundRoll || 0) - v.gr) * Math.min(1, dt * 8);
    this.root.rotation.set(v.gp, s.yaw + v.spin + v.yawOff, v.gr);
    const spd = s.speed || 0;
    v.steer += ((s.steer || 0) - v.steer) * Math.min(1, dt * 8);
    // soft suspension: the body leans into corners and dips under braking
    const ay = s.ay != null ? s.ay : -(s.steer || 0) * Math.min(1, Math.abs(spd) / 25) * 7;
    const ax = s.ax || 0;
    let targetRoll = Math.max(-0.12, Math.min(0.12, ay * 0.009));
    if (s.drift) targetRoll = s.drift * 0.1; // lean into the drift
    let targetPitch = Math.max(-0.08, Math.min(0.08, ax * 0.008));
    if (s.air) targetPitch = Math.max(-0.3, Math.min(0.3, -(s.vy || 0) * 0.02));
    v.roll += (targetRoll - v.roll) * Math.min(1, dt * 4);
    v.pitch += (targetPitch - v.pitch) * Math.min(1, dt * 4);
    // springy bounce over bumps and landings
    v.bounceV += (-v.bounce * 60 - v.bounceV * 7) * dt;
    if (s.vy && Math.abs(s.vy) > 1.5) v.bounceV -= s.vy * 0.004;
    v.bounce += v.bounceV * dt;
    this.body.rotation.set(v.pitch, 0, v.roll, 'YXZ');
    this.body.position.y = v.bounce + (Math.abs(spd) > 2 ? Math.sin(time * 31) * 0.005 * Math.min(1, Math.abs(spd) / 30) : 0);
    for (const w of this.wheels) {
      w.wheel.rotation.x += (spd * dt) / w.r;
      if (w.front) w.holder.rotation.y = -v.steer * 0.42;
    }
    this.flame.visible = !!s.boost && this.view !== 'cockpit';
    if (s.boost) {
      const f = 0.85 + Math.random() * 0.35;
      this.flame.scale.set(f, f, f * 1.25);
    }
    this.shield.visible = !!s.shield;
    if (s.shield) {
      this.barks.forEach((b, i) => {
        const a = time * 2.2 + (i / this.barks.length) * Math.PI * 2;
        b.position.set(Math.cos(a) * 2.5, 0.9 + Math.sin(a * 2) * 0.3, Math.sin(a) * 2.5);
        b.rotation.y = -a;
      });
    }
  }

  worldPoint(local, out = new THREE.Vector3()) {
    out.copy(local);
    this.root.localToWorld(out);
    return out;
  }

  dispose() {
    // loaded models share their geometry between every copy: keep it
    this.root.traverse((o) => { if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose(); });
    if (this.bodyMats) for (const m of this.bodyMats) m.dispose();
    if (this.numberMat) { this.numberMat.map.dispose(); this.numberMat.dispose(); }
    if (this.cockpit) this.cockpit.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    this.paint.dispose();
    this.shirt.dispose();
  }
}

export function makeNameTag(text, color = '#3a2a1a') {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 64;
  const ctx = cv.getContext('2d');
  ctx.font = 'bold 30px Georgia, serif';
  const w = Math.min(240, ctx.measureText(text).width + 30);
  ctx.fillStyle = '#f3ead6';
  ctx.strokeStyle = 'rgba(70,50,30,0.6)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo((256 - w) / 2, 12); ctx.lineTo((256 + w) / 2, 10); ctx.lineTo((256 + w) / 2 + 2, 52); ctx.lineTo((256 - w) / 2 - 1, 54); ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = color;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 33);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
  sp.scale.set(0.15, 0.0375, 1);
  sp.renderOrder = 10;
  return sp;
}

// ---------- items in the world ----------
export function makePinecone() {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: '#8a5530', flatShading: true, roughness: 0.8 });
  const mat2 = new THREE.MeshStandardMaterial({ color: '#a8683a', flatShading: true, roughness: 0.8 });
  const tiers = [[0.55, 0.5, -0.5], [0.62, 0.5, -0.15], [0.55, 0.45, 0.2], [0.42, 0.4, 0.5], [0.26, 0.35, 0.75]];
  tiers.forEach(([r, h, z], i) => {
    const c = new THREE.Mesh(new THREE.ConeGeometry(r, h, 7), i % 2 ? mat : mat2);
    c.rotation.x = -Math.PI / 2;
    c.position.z = z;
    c.rotation.z = i * 0.4;
    c.castShadow = true;
    g.add(c);
  });
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.35, 5), new THREE.MeshStandardMaterial({ color: '#5a3a20' }));
  stem.rotation.x = Math.PI / 2;
  stem.position.z = -0.8;
  g.add(stem);
  g.scale.setScalar(1.3);
  return g;
}

export function makeWoodpecker() {
  const g = new THREE.Group();
  const black = new THREE.MeshStandardMaterial({ color: '#25252c', flatShading: true, roughness: 0.6 });
  const white = new THREE.MeshStandardMaterial({ color: '#f2f2f2', flatShading: true });
  const red = new THREE.MeshStandardMaterial({ color: '#d63a2e', flatShading: true, emissive: '#5a0e08' });
  const beakM = new THREE.MeshStandardMaterial({ color: '#e8b23a', flatShading: true });
  const body = new THREE.Mesh(new THREE.IcosahedronGeometry(0.55, 0), black);
  body.scale.set(0.8, 0.8, 1.4);
  g.add(body);
  const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.36, 0), black);
  head.position.set(0, 0.25, 0.75);
  g.add(head);
  const crest = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.4, 5), red);
  crest.position.set(0, 0.6, 0.7);
  crest.rotation.x = -0.6;
  g.add(crest);
  const beak = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.5, 5), beakM);
  beak.rotation.x = Math.PI / 2;
  beak.position.set(0, 0.22, 1.25);
  g.add(beak);
  const wings = [-1, 1].map((s) => {
    const pivot = new THREE.Group();
    pivot.position.set(s * 0.35, 0.15, 0);
    const w = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.06, 0.6), s < 0 ? black : black);
    w.position.x = s * 0.55;
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.07, 0.25), white);
    stripe.position.set(s * 0.7, 0.01, 0);
    pivot.add(w, stripe);
    g.add(pivot);
    return pivot;
  });
  g.userData.wings = wings;
  g.traverse((o) => { o.castShadow = true; });
  g.scale.setScalar(1.3);
  return g;
}

export function makeSapPuddle() {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: '#e3962b', emissive: '#7a3d00', emissiveIntensity: 0.35, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.9, flatShading: true });
  const main = new THREE.Mesh(new THREE.SphereGeometry(2.2, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2), mat);
  main.scale.set(1, 0.13, 0.85);
  g.add(main);
  for (let i = 0; i < 5; i++) {
    const d = new THREE.Mesh(new THREE.SphereGeometry(0.4 + Math.random() * 0.4, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2), mat);
    const a = Math.random() * Math.PI * 2;
    d.position.set(Math.cos(a) * 2.3, 0, Math.sin(a) * 2.0);
    d.scale.y = 0.35;
    g.add(d);
  }
  g.traverse((o) => { o.receiveShadow = true; });
  return g;
}

// A simple dashboard, steering wheel and window frame for the cockpit view
function makeCockpit(spot, carId, paint) {
  const [ex, ey, ez] = spot.cockpit;
  const g = new THREE.Group();
  const dashMat = new THREE.MeshStandardMaterial({ color: '#1d1f24', roughness: 0.8, flatShading: true });
  const trim = new THREE.MeshStandardMaterial({ color: '#2c2f36', roughness: 0.6, metalness: 0.2, flatShading: true });
  // dashboard across the car, in front of the driver
  const dash = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.26, 0.5), dashMat);
  dash.position.set(0, ey - 0.42, ez + spot.dash + 0.2);
  g.add(dash);
  const hoodTop = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.05, 0.9), paint);
  hoodTop.position.set(0, ey - 0.33, ez + spot.dash + 0.9);
  g.add(hoodTop);
  // instrument pod with a rev needle
  const podY = ey - 0.27, podZ = ez + spot.dash + 0.12;
  const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.05, 18), trim);
  pod.rotation.x = Math.PI / 2 - 0.35;
  pod.position.set(ex, podY, podZ);
  g.add(pod);
  const face = new THREE.Mesh(new THREE.CircleGeometry(0.065, 18), new THREE.MeshBasicMaterial({ color: '#0b0d10' }));
  face.position.set(ex, podY, podZ - 0.027);
  face.rotation.set(-0.35, Math.PI, 0);
  g.add(face);
  const needlePivot = new THREE.Group();
  needlePivot.position.copy(face.position);
  needlePivot.rotation.set(-0.35, Math.PI, 0);
  const needle = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.055, 0.003), new THREE.MeshBasicMaterial({ color: '#ff5a3a' }));
  needle.position.y = 0.025;
  const needleHold = new THREE.Group();
  needleHold.add(needle);
  needlePivot.add(needleHold);
  g.add(needlePivot);
  // steering wheel
  const wheel = new THREE.Group();
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.022, 6, 20), trim);
  wheel.add(rim);
  const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.03, 0.02), trim);
  wheel.add(spoke);
  const spoke2 = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.15, 0.02), trim);
  spoke2.position.y = -0.08;
  wheel.add(spoke2);
  const wheelHold = new THREE.Group();
  wheelHold.position.set(ex, ey - 0.3, ez + spot.dash - 0.05);
  wheelHold.rotation.x = -0.35;
  wheelHold.add(wheel);
  g.add(wheelHold);
  // window frame: A-pillars and roof edge
  const pillarL = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.6, 0.06), dashMat);
  pillarL.position.set(0.86, ey - 0.02, ez + spot.dash + 0.05);
  pillarL.rotation.x = -0.6;
  g.add(pillarL);
  const pillarR = pillarL.clone();
  pillarR.position.x = -0.86;
  g.add(pillarR);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.05, 0.25), dashMat);
  roof.position.set(0, ey + 0.27, ez + spot.dash - 0.15);
  if (carId !== 'buggy') g.add(roof);
  return { group: g, wheel, needle: needleHold };
}
