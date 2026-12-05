// The 3D side of the app: renderer, post-processing, camera modes
// (menu showcase, garage showroom, race, podium) and the render loop.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { buildWorld, heightAt, PODIUM } from './world.js';
import { KartModel } from './models.js';
import { Effects, SkidMarks, Debris } from './effects.js';
import { RaceSession } from './race.js';
import { canvasTexture } from './util.js';
import { settings } from '../settings.js';

export class Game {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.camera = new THREE.PerspectiveCamera(66, 1, 0.3, 3000);
    this.focus = new THREE.Vector3();
    this.mode = 'none';
    this.session = null;
    this.time = 0;
    this.last = performance.now();
    this.fps = { frames: 0, acc: 0, value: 60 };
    this.onFrame = null;
    this.garage = null;
    settings.on((k) => {
      if (k === 'quality' || k === 'bloom' || k === 'renderScale') { this.setupComposer(); this.resize(); }
      if (k === 'shadows' && this.world) this.world.sun.castShadow = settings.get('shadows');
    });
  }

  get quality() { return settings.get('quality'); }

  // Builds the world. Heavy, so it runs after the loading screen is painted.
  init(trackId = 'pines') {
    this.loadTrack(trackId);
    window.addEventListener('resize', () => this.resize());
    this.start();
  }

  start() { this.last = performance.now(); this.renderer.setAnimationLoop(() => this.frame()); this.running = true; }
  stop() { this.renderer.setAnimationLoop(null); this.running = false; }

  get trackId() { return this.world ? this.world.trackId : null; }

  // Build (or rebuild) the world for a track. Takes a few seconds.
  loadTrack(trackId, force = false) {
    const style = settings.get('style');
    if (!force && this.world && this.world.trackId === trackId && this.world.style === style) return false;
    const wasMenu = this.mode === 'menu';
    if (this.world) {
      this.clearSession();
      if (this.showKart) { this.scene.remove(this.showKart.root); this.showKart.dispose(); this.showKart = null; }
      this.world.dispose();
    }
    this.world = buildWorld(this.renderer, this.quality, trackId, style);
    this.world.sun.castShadow = settings.get('shadows');
    this.track = this.world.track;
    this.scene = this.world.scene;
    this.effects = new Effects(this.scene);
    this.skids = new SkidMarks(this.scene);
    this.debris = new Debris(this.scene, heightAt);
    this.buildPodium();
    this.setupComposer();
    this.resize();
    if (wasMenu) this.mode = 'none';
    return true;
  }

  needsRebuild(trackId) {
    return !this.world || this.world.trackId !== trackId || this.world.style !== settings.get('style');
  }

  setupComposer() {
    if (!this.world) return;
    const r = this.renderer;
    const q = this.quality;
    const base = q === 'high' ? Math.min(window.devicePixelRatio, 2) : q === 'medium' ? Math.min(window.devicePixelRatio, 1.25) : 1;
    r.setPixelRatio(Math.max(0.4, base * settings.get('renderScale')));
    const sm = q === 'low' ? 1024 : q === 'medium' ? 2048 : 4096;
    this.world.sun.shadow.mapSize.set(sm, sm);
    if (this.world.sun.shadow.map) { this.world.sun.shadow.map.dispose(); this.world.sun.shadow.map = null; }
    if (this.composer) { this.composer.dispose?.(); this.composer = null; }
    if (q === 'low' || !settings.get('bloom')) return;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(r, rt);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.38, 0.5, 0.88);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.composer) {
      this.composer.setPixelRatio(this.renderer.getPixelRatio());
      this.composer.setSize(w, h);
    }
    if (this.effects) this.effects.setScale((h * this.renderer.getPixelRatio()) / (2 * Math.tan((this.camera.fov * Math.PI) / 360)));
  }

  // ------------------------------------------------------------------
  // Main menu showcase: your car parked by the road, camera drifting round
  // ------------------------------------------------------------------
  showcase(car, color, style = null) {
    this.clearSession();
    this.mode = 'menu';
    this.podium.group.visible = false;
    this.world.setBoxesVisible(true);
    const key = car + JSON.stringify(style || {});
    if (!this.showKart || this.showKartKey !== key) {
      if (this.showKart) { this.scene.remove(this.showKart.root); this.showKart.dispose(); }
      this.showKart = new KartModel(car, color, { style });
      this.showKartKey = key;
      this.scene.add(this.showKart.root);
    } else this.showKart.setColor(color);
    const p = this.track.pointAt(this.track.startIdx - 30, 3);
    this.showPos = p;
    this.showKart.root.visible = true;
    if (this.camera.fov !== 50) { this.camera.fov = 50; this.camera.updateProjectionMatrix(); }
  }

  updateShowcase(dt) {
    const p = this.showPos;
    const k = this.showKart;
    k.update({ x: p.x, y: p.y, z: p.z, yaw: p.yaw + 0.5, speed: 0, steer: Math.sin(this.time * 0.7) * 0.6 }, dt, this.time);
    const a = this.time * 0.1 + 2.2;
    const rad = 11.5;
    // the car sits right of centre so the menu fits on the left
    this.camera.position.set(p.x + Math.sin(a) * rad, p.y + 2.6 + Math.sin(this.time * 0.3) * 0.3, p.z + Math.cos(a) * rad);
    const side = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a)); // camera's right
    const look = new THREE.Vector3(p.x, p.y + 1.1, p.z).addScaledVector(side, -3.6);
    this.camera.lookAt(look);
    this.focus.set(p.x, p.y, p.z);
  }

  // ------------------------------------------------------------------
  // Garage: a dark showroom with a turntable you can spin with the mouse
  // ------------------------------------------------------------------
  buildGarage() {
    const s = new THREE.Scene();
    s.background = new THREE.Color('#0b0d11');
    s.fog = new THREE.Fog('#0b0d11', 16, 42);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(60, 64), new THREE.MeshStandardMaterial({ color: '#14171d', roughness: 0.32, metalness: 0.5 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    s.add(floor);
    const table = new THREE.Group();
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(3.7, 3.8, 0.16, 72), new THREE.MeshStandardMaterial({ color: '#1d2129', roughness: 0.25, metalness: 0.7 }));
    disc.position.y = 0.08;
    disc.receiveShadow = true;
    table.add(disc);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.76, 0.025, 6, 96), new THREE.MeshBasicMaterial({ color: '#6fc3ff' }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.165;
    table.add(ring);
    // a few spokes so you can see the table turn
    for (let i = 0; i < 12; i++) {
      const sp = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.01, 1.2), new THREE.MeshBasicMaterial({ color: '#2c333f' }));
      const a = (i / 12) * Math.PI * 2;
      sp.position.set(Math.sin(a) * 3, 0.17, Math.cos(a) * 3);
      sp.rotation.y = a;
      table.add(sp);
    }
    s.add(table);
    // light strips on the walls
    const stripMat = new THREE.MeshBasicMaterial({ color: '#c9d6e6' });
    for (let i = 0; i < 14; i++) {
      const a = -1.2 + (i / 13) * 2.4 + Math.PI;
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.12, 7, 0.12), stripMat);
      strip.position.set(Math.sin(a) * 20, 3.5, Math.cos(a) * 20);
      s.add(strip);
    }
    const ceil = new THREE.Mesh(new THREE.RingGeometry(5.5, 5.8, 64), new THREE.MeshBasicMaterial({ color: '#e8eef7', side: THREE.DoubleSide }));
    ceil.rotation.x = Math.PI / 2;
    ceil.position.y = 7.5;
    s.add(ceil);
    s.add(new THREE.HemisphereLight('#9fb4d0', '#0a0b0e', 0.55));
    const key = new THREE.SpotLight('#ffffff', 220, 30, 0.7, 0.6, 1.6);
    key.position.set(5, 9, 6);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    s.add(key, key.target);
    const rimA = new THREE.DirectionalLight('#7fb8ff', 1.3);
    rimA.position.set(-6, 4, -7);
    const rimB = new THREE.DirectionalLight('#ffd2a6', 0.8);
    rimB.position.set(7, 3, -5);
    s.add(rimA, rimB);
    this.garage = { scene: s, table, kart: null, yaw: 0.6, spin: 0, auto: true, dist: 8.6, drag: null };
    // drag to rotate, wheel to zoom
    const g = this.garage;
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'garage') return;
      g.drag = { x: e.clientX, t: performance.now() };
      g.auto = false;
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (this.mode !== 'garage' || !g.drag) return;
      const dx = e.clientX - g.drag.x;
      g.drag.x = e.clientX;
      g.yaw += dx * 0.008;
      g.spin = dx * 0.5;
    });
    const up = () => { g.drag = null; };
    this.canvas.addEventListener('pointerup', up);
    this.canvas.addEventListener('pointercancel', up);
    this.canvas.addEventListener('wheel', (e) => {
      if (this.mode !== 'garage') return;
      g.dist = Math.max(6, Math.min(12, g.dist + Math.sign(e.deltaY) * 0.5));
    }, { passive: true });
  }

  showGarage(car, color, style = null) {
    this.clearSession();
    if (!this.garage) this.buildGarage();
    const g = this.garage;
    const key = car + JSON.stringify(style || {});
    if (!g.kart || g.kartKey !== key) {
      if (g.kart) { g.table.remove(g.kart.root); g.kart.dispose(); }
      g.kart = new KartModel(car, color, { style });
      g.kartKey = key;
      g.kart.root.position.y = 0.16;
      g.table.add(g.kart.root);
    } else g.kart.setColor(color);
    if (this.mode !== 'garage') { g.auto = true; g.dist = 8.6; }
    this.mode = 'garage';
    this.camera.fov = 40;
    this.camera.updateProjectionMatrix();
  }

  garagePaint(color) { if (this.garage?.kart) this.garage.kart.setColor(color); }


  updateGarage(dt) {
    const g = this.garage;
    if (g.auto) g.yaw += dt * 0.25;
    else if (!g.drag) { g.yaw += g.spin * dt; g.spin *= Math.exp(-dt * 3); }
    g.table.rotation.y = g.yaw;
    if (g.kart) g.kart.update({ x: 0, y: 0.16, z: 0, yaw: 0, speed: 0, steer: Math.sin(this.time * 0.6) * 0.4 }, dt, this.time);
    // back off on narrow windows so the car still fits between the two side panels
    const wide = window.innerWidth / window.innerHeight;
    const dist = (g.dist / 8.6) * Math.max(8.6, 15 / wide);
    this.camera.position.set(0, 2.3 * (dist / 8.6), dist);
    this.camera.lookAt(-0.35, 0.75, 0);
  }

  // ------------------------------------------------------------------
  // Race
  // ------------------------------------------------------------------
  startRace(info, opts) {
    this.clearSession();
    if (this.showKart) this.showKart.root.visible = false;
    this.podium.group.visible = false;
    this.mode = 'race';
    this.camera.fov = settings.get('fov');
    this.camera.updateProjectionMatrix();
    this.session = new RaceSession(this, info, opts);
    return this.session;
  }

  clearSession() {
    if (this.session) { this.session.dispose(); this.session = null; }
    this.clearPodiumKarts();
  }

  // ------------------------------------------------------------------
  // Podium
  // ------------------------------------------------------------------
  buildPodium() {
    const g = new THREE.Group();
    const y = heightAt(PODIUM.x, PODIUM.z);
    g.position.set(PODIUM.x, y, PODIUM.z);
    const blocks = [
      { place: 1, x: 0, h: 2.6, color: '#f2c14e' },
      { place: 2, x: -5.4, h: 1.8, color: '#c9d1d9' },
      { place: 3, x: 5.4, h: 1.2, color: '#d08a4f' },
    ];
    this.podiumSpots = [];
    for (const b of blocks) {
      const tex = canvasTexture(128, 128, (ctx, w, h) => {
        ctx.fillStyle = b.color; ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.fillRect(0, h - 18, w, 18);
        ctx.font = 'bold 84px "Barlow Condensed", Arial, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff'; ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 6;
        ctx.strokeText(String(b.place), w / 2, h / 2); ctx.fillText(String(b.place), w / 2, h / 2);
      });
      const side = new THREE.MeshStandardMaterial({ color: b.color, roughness: 0.5, metalness: 0.2, flatShading: true });
      const front = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, metalness: 0.2 });
      const mats = [side, side, side, side, front, side];
      const m = new THREE.Mesh(new THREE.BoxGeometry(5, b.h, 5), mats);
      m.position.set(b.x, b.h / 2, 0);
      m.castShadow = m.receiveShadow = true;
      g.add(m);
      this.podiumSpots[b.place - 1] = new THREE.Vector3(b.x, b.h, 0);
    }
    const stage = new THREE.Mesh(new THREE.CylinderGeometry(11, 12, 0.5, 10), new THREE.MeshStandardMaterial({ color: '#3a3f48', flatShading: true, roughness: 0.7 }));
    stage.position.y = 0.1;
    stage.receiveShadow = true;
    g.add(stage);
    const poleM = new THREE.MeshStandardMaterial({ color: '#2a2e35', flatShading: true });
    for (const px of [-10, 10]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.18, 8, 6), poleM);
      pole.position.set(px, 4, -2.5);
      pole.castShadow = true;
      g.add(pole);
    }
    const flagCols = ['#d94f3d', '#f2c14e', '#3fa7d6', '#6cbf4a', '#e868a8'];
    for (let i = 0; i < 17; i++) {
      const t = i / 16;
      const x = -10 + t * 20, yy = 7.6 - Math.sin(t * Math.PI) * 1.4;
      const f = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.9, 3), new THREE.MeshStandardMaterial({ color: flagCols[i % flagCols.length], flatShading: true }));
      f.rotation.x = Math.PI;
      f.position.set(x, yy - 0.45, -2.5);
      g.add(f);
    }
    g.visible = false;
    this.scene.add(g);
    this.podium = { group: g, y };
  }

  showPodium(results) {
    this.clearSession();
    if (this.showKart) this.showKart.root.visible = false;
    this.world.setBoxesVisible(false);
    this.mode = 'podium';
    this.podium.group.visible = true;
    this.podiumKarts = [];
    results.slice(0, 3).forEach((r, i) => {
      const k = new KartModel(r.car, r.color, { name: r.name, nameColor: r.bot ? '#1d2a3a' : '#7a2a10', style: r.style });
      this.scene.add(k.root);
      this.podiumKarts.push({ k, spot: this.podiumSpots[i], place: i });
    });
    this.podiumT = 0;
    this.camera.fov = 45;
    this.camera.updateProjectionMatrix();
  }

  clearPodiumKarts() {
    if (!this.podiumKarts) return;
    for (const p of this.podiumKarts) { this.scene.remove(p.k.root); p.k.dispose(); }
    this.podiumKarts = null;
  }

  updatePodium(dt) {
    this.podiumT += dt;
    const base = this.podium.group.position;
    for (const p of this.podiumKarts || []) {
      const delay = (2 - p.place) * 0.5 + 0.3;
      const t = Math.max(0, this.podiumT - delay);
      const drop = Math.max(0, 6 - t * 14);
      const bounce = t > 0.43 ? Math.abs(Math.sin((t - 0.43) * 6)) * Math.exp(-(t - 0.43) * 3) * 0.8 : 0;
      const x = base.x + p.spot.x, z = base.z + p.spot.z;
      p.k.update({ x, y: base.y + p.spot.y + drop + bounce, z, yaw: Math.sin(this.time * 0.6 + p.place) * 0.25, speed: 0, steer: 0 }, dt, this.time);
      p.k.root.visible = this.podiumT > delay;
      if (p.place === 0 && Math.random() < dt * 30 && this.podiumT > 1) {
        const cols = [[1.5, 0.4, 0.3], [1.5, 1.2, 0.3], [0.3, 0.9, 1.6], [0.4, 1.4, 0.5], [1.4, 0.5, 1.2]];
        const c = cols[Math.floor(Math.random() * cols.length)];
        this.effects.sparks.spawn(base.x + (Math.random() - 0.5) * 18, base.y + 10 + Math.random() * 3, base.z + (Math.random() - 0.5) * 6,
          (Math.random() - 0.5) * 2, -1, (Math.random() - 0.5) * 2, 3.5, 0.5, c[0], c[1], c[2], 1, 1.2, 0.6, 0);
      }
    }
    // podium sits on the left of the screen; results list is on the right
    const a = Math.sin(this.time * 0.25) * 0.25;
    this.camera.position.set(base.x + 3 + Math.sin(a) * 24, base.y + 7, base.z + Math.cos(a) * 24);
    this.camera.lookAt(base.x + 6, base.y + 2.2, base.z);
    this.focus.copy(base);
  }

  // ------------------------------------------------------------------
  frame() {
    if (!this.world) return;
    const now = performance.now();
    const elapsed = (now - this.last) / 1000;
    const dt = Math.min(0.05, elapsed);
    this.last = now;
    this.time += dt;
    this.fps.frames++; this.fps.acc += elapsed;
    if (this.fps.acc > 0.5) { this.fps.value = this.fps.frames / this.fps.acc; this.fps.frames = 0; this.fps.acc = 0; }

    let scene = this.scene;
    if (this.mode === 'race' && this.session) {
      // Physics already runs in fixed steps. Allow it to catch up on slow
      // frames, with a bound on work after a tab suspension.
      this.session.update(Math.min(0.25, elapsed));
    } else if (this.mode === 'menu' && this.showKart) {
      this.updateShowcase(dt);
      this.chimAcc = (this.chimAcc || 0) + dt;
      if (this.chimAcc > 0.2) { this.chimAcc = 0; this.effects.chimney(this.world.cabin.chimneyTop); }
    } else if (this.mode === 'podium') this.updatePodium(dt);
    else if (this.mode === 'garage' && this.garage) { this.updateGarage(dt); scene = this.garage.scene; }

    if (scene === this.scene) {
      this.world.update(dt, this.time, this.focus, this.camera.position);
      this.effects.update(dt);
      this.debris.update(dt);
    }
    if (this.onFrame) this.onFrame(dt);
    if (this.composer) {
      this.renderPass.scene = scene;
      this.composer.render(dt);
    } else this.renderer.render(scene, this.camera);
  }
}
