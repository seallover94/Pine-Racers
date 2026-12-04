// Particle effects: drift sparks, boost embers, dust, smoke, hit stars.
import * as THREE from 'three';

const VERT = `
  attribute float aSize;
  attribute vec4 aColor;
  varying vec4 vColor;
  uniform float uScale;
  void main() {
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uScale / max(0.1, -mv.z);
    gl_Position = projectionMatrix * mv;
  }`;

const FRAG_SOFT = `
  varying vec4 vColor;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    if (d > 0.5) discard;
    float a = smoothstep(0.5, 0.0, d);
    gl_FragColor = vec4(vColor.rgb, vColor.a * a);
  }`;

const FRAG_SPARK = `
  varying vec4 vColor;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    if (d > 0.5) discard;
    float a = pow(smoothstep(0.5, 0.0, d), 1.6);
    gl_FragColor = vec4(vColor.rgb * (1.0 + a), vColor.a * a);
  }`;

export class Particles {
  constructor(max, additive) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.size = new Float32Array(max);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.size0 = new Float32Array(max);
    this.grow = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.alpha0 = new Float32Array(max);
    this.next = 0;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.uniforms = { uScale: { value: 400 } };
    const m = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: additive ? FRAG_SPARK : FRAG_SOFT,
      uniforms: this.uniforms, transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.geo = g;
  }

  spawn(x, y, z, vx, vy, vz, life, size, r, gg, b, a = 1, grav = 0, drag = 0, grow = 0) {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.col[i * 4] = r; this.col[i * 4 + 1] = gg; this.col[i * 4 + 2] = b; this.col[i * 4 + 3] = a;
    this.life[i] = life; this.maxLife[i] = life;
    this.size[i] = size; this.size0[i] = size; this.grow[i] = grow;
    this.grav[i] = grav; this.drag[i] = drag; this.alpha0[i] = a;
  }

  update(dt) {
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) { if (this.size[i] !== 0) { this.size[i] = 0; } continue; }
      this.life[i] -= dt;
      const t = Math.max(0, this.life[i] / this.maxLife[i]);
      const d = Math.exp(-this.drag[i] * dt);
      this.vel[i * 3] *= d; this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * d - this.grav[i] * dt; this.vel[i * 3 + 2] *= d;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      this.size[i] = this.size0[i] * (1 + this.grow[i] * (1 - t));
      this.col[i * 4 + 3] = this.alpha0[i] * Math.min(1, t * 2.5);
      if (this.life[i] <= 0) this.size[i] = 0;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aColor.needsUpdate = true;
    this.geo.attributes.aSize.needsUpdate = true;
  }
}

// Tyre marks left on the ground when sliding or braking hard
export class SkidMarks {
  constructor(scene, max = 4000) {
    this.max = max;
    this.pos = new Float32Array(max * 6 * 3);
    this.alpha = new Float32Array(max * 6);
    this.next = 0;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4,
      vertexShader: 'attribute float aAlpha; varying float vA; void main(){ vA = aAlpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'varying float vA; void main(){ gl_FragColor = vec4(0.05,0.05,0.05, vA); }',
    });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.geo = g;
    this.last = new Map();
    scene.add(this.mesh);
  }

  // channel: an id per wheel; p: world point on the ground; strength 0..1
  add(channel, p, yaw, strength) {
    const prev = this.last.get(channel);
    if (strength <= 0.05) { this.last.delete(channel); return; }
    const cur = { x: p.x, y: p.y + 0.04, z: p.z, yaw };
    if (prev && Math.hypot(cur.x - prev.x, cur.z - prev.z) > 0.35) {
      if (Math.hypot(cur.x - prev.x, cur.z - prev.z) < 4) this.quad(prev, cur, Math.min(0.55, strength * 0.6));
      this.last.set(channel, cur);
    } else if (!prev) this.last.set(channel, cur);
  }

  quad(a, b, alpha) {
    const w = 0.17;
    const ax = Math.cos(a.yaw) * w, az = -Math.sin(a.yaw) * w;
    const bx = Math.cos(b.yaw) * w, bz = -Math.sin(b.yaw) * w;
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    const v = [
      a.x - ax, a.y, a.z - az, b.x - bx, b.y, b.z - bz, b.x + bx, b.y, b.z + bz,
      a.x - ax, a.y, a.z - az, b.x + bx, b.y, b.z + bz, a.x + ax, a.y, a.z + az,
    ];
    this.pos.set(v, i * 18);
    for (let k = 0; k < 6; k++) this.alpha[i * 6 + k] = alpha;
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aAlpha.needsUpdate = true;
  }

  clear() {
    this.alpha.fill(0);
    this.geo.attributes.aAlpha.needsUpdate = true;
    this.last.clear();
  }
}

// Pieces that fly when you smash a fence, bush or rock
const DEBRIS = {
  fence: { n: 7, size: [0.14, 0.14, 1.2], colors: ['#8b6a48', '#7a5a3a', '#9a7552'] },
  bush: { n: 10, size: [0.45, 0.35, 0.45], colors: ['#4f8a35', '#5f9a3e', '#3f7a2c'] },
  rock: { n: 8, size: [0.35, 0.3, 0.35], colors: ['#8d8a82', '#7a776f', '#9d9a92'] },
  crate: { n: 9, size: [0.6, 0.08, 0.5], colors: ['#c9a77a', '#b8915f', '#d6b98f'] },
};
export class Debris {
  constructor(scene, heightAt, max = 260) {
    this.max = max;
    this.heightAt = heightAt;
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.9 }), max);
    this.mesh.castShadow = true;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.parts = [];
    for (let i = 0; i < max; i++) {
      this.parts.push({ life: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(), w: new THREE.Vector3(), s: new THREE.Vector3() });
      this.mesh.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0));
      this.mesh.setColorAt(i, new THREE.Color('#ffffff'));
    }
    this.next = 0;
    this.m = new THREE.Matrix4();
    this.dq = new THREE.Quaternion();
    this.eu = new THREE.Euler();
    this.col = new THREE.Color();
    scene.add(this.mesh);
  }

  burst(kind, x, y, z, vx, vz) {
    const d = DEBRIS[kind];
    if (!d) return;
    for (let i = 0; i < d.n; i++) {
      const part = this.parts[this.next];
      const idx = this.next;
      this.next = (this.next + 1) % this.max;
      part.life = 4 + Math.random();
      part.p.set(x + (Math.random() - 0.5) * 1.5, y + 0.5 + Math.random(), z + (Math.random() - 0.5) * 1.5);
      part.v.set(vx * (0.4 + Math.random() * 0.5) + (Math.random() - 0.5) * 6, 3 + Math.random() * 5, vz * (0.4 + Math.random() * 0.5) + (Math.random() - 0.5) * 6);
      part.w.set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
      part.q.setFromEuler(this.eu.set(Math.random() * 3, Math.random() * 3, Math.random() * 3));
      const j = 0.7 + Math.random() * 0.6;
      part.s.set(d.size[0] * j, d.size[1] * j, d.size[2] * j);
      this.mesh.setColorAt(idx, this.col.set(d.colors[Math.floor(Math.random() * d.colors.length)]));
    }
    this.mesh.instanceColor.needsUpdate = true;
  }

  update(dt) {
    let any = false;
    for (let i = 0; i < this.max; i++) {
      const part = this.parts[i];
      if (part.life <= 0) continue;
      any = true;
      part.life -= dt;
      part.v.y -= 18 * dt;
      part.p.addScaledVector(part.v, dt);
      const g = this.heightAt(part.p.x, part.p.z) + part.s.y * 0.5;
      if (part.p.y < g) {
        part.p.y = g;
        part.v.y = Math.abs(part.v.y) * 0.3;
        part.v.x *= 0.6; part.v.z *= 0.6;
        part.w.multiplyScalar(0.6);
      }
      this.dq.setFromEuler(this.eu.set(part.w.x * dt, part.w.y * dt, part.w.z * dt));
      part.q.multiply(this.dq);
      const shrink = Math.min(1, part.life);
      this.sv = this.sv || new THREE.Vector3();
      this.m.compose(part.p, part.q, this.sv.copy(part.s).multiplyScalar(shrink));
      if (part.life <= 0) this.m.makeScale(0, 0, 0);
      this.mesh.setMatrixAt(i, this.m);
    }
    if (any) this.mesh.instanceMatrix.needsUpdate = true;
  }
}

export const DRIFT_COLORS = [
  null,
  [0.35, 0.7, 1.6],   // blue
  [1.6, 0.75, 0.15],  // orange
  [1.2, 0.35, 1.6],   // purple
];

export class Effects {
  constructor(scene) {
    this.sparks = new Particles(1500, true);
    this.smoke = new Particles(1400, false);
    scene.add(this.sparks.points, this.smoke.points);
  }

  setScale(px) {
    this.sparks.uniforms.uScale.value = px;
    this.smoke.uniforms.uScale.value = px;
  }

  update(dt) {
    this.sparks.update(dt);
    this.smoke.update(dt);
  }

  driftSparks(p, level, dir) {
    const c = DRIFT_COLORS[level];
    if (!c) {
      // tyre smoke before the first level
      if (Math.random() < 0.3) this.smoke.spawn(p.x, p.y + 0.2, p.z, (Math.random() - 0.5) * 2, 0.8 + Math.random(), (Math.random() - 0.5) * 2, 0.5, 0.35, 0.92, 0.92, 0.92, 0.15, -0.5, 2, 1.5);
      return;
    }
    // more, bigger, longer-lived sparks as the charge goes up so you can see it coming
    const n = [0, 1, 2, 3][level];
    for (let i = 0; i < n; i++) {
      this.sparks.spawn(p.x, p.y + 0.15, p.z,
        (Math.random() - 0.5) * 5 + dir * 3, 1.5 + Math.random() * (2.5 + level), (Math.random() - 0.5) * 5,
        0.16 + Math.random() * 0.16 + level * 0.05, 0.26 + level * 0.08, c[0], c[1], c[2], 0.95, 18, 1.5);
    }
  }

  // White tyre smoke from the rear wheels while drifting
  driftSmoke(p, amount = 1) {
    if (Math.random() > 0.3 * amount) return;
    this.smoke.spawn(p.x, p.y + 0.25, p.z, (Math.random() - 0.5) * 2, 0.6 + Math.random() * 0.8, (Math.random() - 0.5) * 2,
      0.6, 0.38, 0.93, 0.93, 0.95, 0.13, -0.4, 2, 1.6);
  }

  // The bang when a mini-turbo fires: a flash and a spray of coloured sparks out the back
  turboBurst(p, back, level) {
    const c = DRIFT_COLORS[level] || [1.6, 0.9, 0.3];
    const n = [0, 12, 18, 26][level] || 12;
    for (let i = 0; i < n; i++) {
      const s = 6 + Math.random() * 10;
      this.sparks.spawn(p.x, p.y + 0.3, p.z,
        back.x * s + (Math.random() - 0.5) * 6, 1 + Math.random() * 4, back.z * s + (Math.random() - 0.5) * 6,
        0.3 + Math.random() * 0.25, 0.32 + level * 0.1, c[0], c[1], c[2], 1, 6, 2.5);
    }
    this.sparks.spawn(p.x, p.y + 0.4, p.z, 0, 0, 0, 0.14, 0.6 + level * 0.2, c[0] * 0.5, c[1] * 0.5, c[2] * 0.5, 0.5, 0, 0, 1.2);
  }

  // Glowing streaks left behind the rear wheels while boosting
  boostTrail(p, level) {
    const c = DRIFT_COLORS[level] || [1.5, 0.75, 0.25];
    this.sparks.spawn(p.x, p.y + 0.2, p.z, (Math.random() - 0.5) * 0.4, 0.2, (Math.random() - 0.5) * 0.4,
      0.25, 0.3, c[0] * 0.7, c[1] * 0.7, c[2] * 0.7, 0.6, 0, 3, -0.5);
  }

  boostEmbers(p, back) {
    for (let i = 0; i < 2; i++) {
      this.sparks.spawn(p.x, p.y, p.z,
        back.x * 10 + (Math.random() - 0.5) * 3, 1 + Math.random() * 2, back.z * 10 + (Math.random() - 0.5) * 3,
        0.3, 0.7, 1.6, 0.6 + Math.random() * 0.5, 0.15, 1, 3, 3);
    }
  }

  dust(p, r = 0.62, g = 0.5, b = 0.36, strength = 1) {
    this.smoke.spawn(p.x + (Math.random() - 0.5), p.y + 0.3, p.z + (Math.random() - 0.5),
      (Math.random() - 0.5) * 3, 1.5 + Math.random() * 1.5, (Math.random() - 0.5) * 3,
      0.8, 0.7 * strength, r, g, b, 0.32, -0.5, 1.5, 2);
  }

  chimney(p) {
    this.smoke.spawn(p.x + (Math.random() - 0.5) * 0.4, p.y, p.z + (Math.random() - 0.5) * 0.4,
      0.6 + Math.random() * 0.5, 2 + Math.random(), (Math.random() - 0.5) * 0.6,
      4.5, 2.2, 0.85, 0.85, 0.85, 0.5, -0.1, 0.2, 3.5);
  }

  burst(p, r, g, b, n = 30, speed = 9) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, u = Math.random() * 2 - 1;
      const s = speed * (0.5 + Math.random() * 0.5);
      const q = Math.sqrt(1 - u * u);
      this.sparks.spawn(p.x, p.y + 1, p.z, Math.cos(a) * q * s, Math.abs(u) * s + 2, Math.sin(a) * q * s, 0.6 + Math.random() * 0.3, 0.9, r, g, b, 1, 12, 2.5);
    }
  }

  puff(p, n = 14, r = 0.95, g = 0.95, b = 0.95) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      this.smoke.spawn(p.x, p.y + 0.6, p.z, Math.cos(a) * 4, 1 + Math.random() * 2, Math.sin(a) * 4, 0.7, 1.0, r, g, b, 0.45, 0, 2.5, 1.6);
    }
  }
}
