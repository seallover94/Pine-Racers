// What the weather looks like: sky, light, fog, a wet road, falling rain or
// snow and stars at night. The world builds one of these and the race turns
// it on with setWeather(id).
import * as THREE from 'three';

const LOOK = {
  // sky top / horizon, fog thickness (multiplies the track's own), light levels
  rain:  { top: '#4c5561', horizon: '#8d97a2', fog: 3.4, sun: 0.28, hemi: 0.72, env: 0.55, wet: true },
  snow:  { top: '#8a94a5', horizon: '#d5dbe4', fogAbs: 0.0085, fogColor: '#dce2ea', sun: 0.35, hemi: 0.95, env: 0.6 },
  fog:   { top: '#a3adb7', horizon: '#c2cad1', fogAbs: 0.017, sun: 0.45, hemi: 0.9, env: 0.7 },
  night: { top: '#03060f', horizon: '#141d33', fog: 1.6, fogColor: '#0d1424', sun: 0.42, sunColor: '#9fb3ff', hemi: 0.22, hemiSky: '#5a6c9c', hemiGround: '#17161c', env: 0.12, stars: true },
};

function dotTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.5, 'rgba(255,255,255,0.7)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 32, 32);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function createWeatherFx({ scene, sun, hemi, sky, clouds }) {
  const base = {
    top: sky.top.clone(), horizon: sky.horizon.clone(),
    fogColor: scene.fog.color.clone(), fogDensity: scene.fog.density, bg: scene.background.clone(),
    sun: sun.intensity, sunColor: sun.color.clone(),
    hemi: hemi.intensity, hemiSky: hemi.color.clone(), hemiGround: hemi.groundColor.clone(),
    env: scene.environmentIntensity ?? 1,
  };
  // the road materials (tagged by the world) get a wet sheen in the rain
  const roads = [];
  scene.traverse((o) => {
    const m = o.material;
    if (m && !Array.isArray(m) && m.userData?.road && !roads.some((r) => r.m === m)) roads.push({ m, rough: m.roughness, metal: m.metalness, color: m.color.clone() });
  });

  // ---- rain: short falling streaks in a box that follows the camera ----
  const W = 70, H = 30;
  const LIFT = H / 2 - 5;   // the box sits mostly above the road, not under it
  const RAIN = 2200;
  const rainPos = new Float32Array(RAIN * 6);
  const drops = new Float32Array(RAIN * 3);
  for (let i = 0; i < RAIN; i++) { drops[i * 3] = (Math.random() - 0.5) * W; drops[i * 3 + 1] = (Math.random() - 0.5) * H; drops[i * 3 + 2] = (Math.random() - 0.5) * W; }
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
  const rain = new THREE.LineSegments(rainGeo, new THREE.LineBasicMaterial({ color: '#c3d0dc', transparent: true, opacity: 0.42, depthWrite: false }));
  rain.frustumCulled = false;
  rain.visible = false;
  scene.add(rain);

  // ---- snow: soft flakes drifting down ----
  const SNOW = 6000;
  const snowPos = new Float32Array(SNOW * 3);
  const flakes = new Float32Array(SNOW * 4);
  for (let i = 0; i < SNOW; i++) { flakes[i * 4] = (Math.random() - 0.5) * W; flakes[i * 4 + 1] = (Math.random() - 0.5) * H; flakes[i * 4 + 2] = (Math.random() - 0.5) * W; flakes[i * 4 + 3] = Math.random() * 6.28; }
  const snowGeo = new THREE.BufferGeometry();
  snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
  const snow = new THREE.Points(snowGeo, new THREE.PointsMaterial({ map: dotTexture(), color: '#ffffff', size: 0.26, transparent: true, opacity: 0.9, depthWrite: false }));
  snow.frustumCulled = false;
  snow.visible = false;
  scene.add(snow);

  // ---- stars for night ----
  const STARS = 1400;
  const starPos = new Float32Array(STARS * 3);
  for (let i = 0; i < STARS; i++) {
    const u = Math.random(), v = Math.random() * 0.9 + 0.08; // upper sky only
    const th = u * Math.PI * 2, y = v;
    const r = Math.sqrt(1 - y * y);
    starPos.set([Math.cos(th) * r * 1500, y * 1500, Math.sin(th) * r * 1500], i * 3);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: '#dfe8ff', size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.85, depthWrite: false }));
  stars.frustumCulled = false;
  stars.visible = false;
  scene.add(stars);

  let current = 'clear';
  let wind = 0;

  function setWeather(id) {
    const L = LOOK[id];
    current = L ? id : 'clear';
    sky.top.copy(base.top); sky.horizon.copy(base.horizon);
    scene.fog.color.copy(base.fogColor); scene.fog.density = base.fogDensity;
    sun.intensity = base.sun; sun.color.copy(base.sunColor);
    hemi.intensity = base.hemi; hemi.color.copy(base.hemiSky); hemi.groundColor.copy(base.hemiGround);
    scene.environmentIntensity = base.env;
    for (const r of roads) { r.m.roughness = r.rough; r.m.metalness = r.metal; r.m.color.copy(r.color); }
    if (L) {
      sky.top.set(L.top); sky.horizon.set(L.horizon);
      scene.fog.color.set(L.fogColor || L.horizon);
      scene.fog.density = L.fogAbs ?? base.fogDensity * L.fog;
      sun.intensity = base.sun * L.sun;
      if (L.sunColor) sun.color.set(L.sunColor);
      hemi.intensity = base.hemi * L.hemi;
      if (L.hemiSky) hemi.color.set(L.hemiSky);
      if (L.hemiGround) hemi.groundColor.set(L.hemiGround);
      scene.environmentIntensity = base.env * L.env;
      if (L.wet) for (const r of roads) { r.m.roughness = 0.32; r.m.metalness = 0.2; r.m.color.multiplyScalar(0.78); }
    }
    if (scene.background?.isColor) scene.background.copy(scene.fog.color);
    rain.visible = current === 'rain';
    snow.visible = current === 'snow';
    stars.visible = current === 'night';
    if (clouds) clouds.visible = current !== 'night' && current !== 'fog';
    wind = current === 'snow' ? 4 : current === 'rain' ? 2 : 0;
  }

  function update(dt, time, cam) {
    if (!cam) return;
    if (stars.visible) stars.position.copy(cam);
    if (rain.visible) {
      const fall = 26 * dt;
      for (let i = 0; i < RAIN; i++) {
        let y = drops[i * 3 + 1] - fall;
        if (y < -H / 2) y += H;
        drops[i * 3 + 1] = y;
        const x = cam.x + wrap(drops[i * 3], cam.x);
        const z = cam.z + wrap(drops[i * 3 + 2], cam.z);
        const yy = cam.y + y + LIFT;
        rainPos.set([x, yy, z, x + wind * 0.03, yy + 0.75, z], i * 6);
      }
      rainGeo.attributes.position.needsUpdate = true;
    }
    if (snow.visible) {
      for (let i = 0; i < SNOW; i++) {
        let y = flakes[i * 4 + 1] - 2.2 * dt;
        if (y < -H / 2) y += H;
        flakes[i * 4 + 1] = y;
        flakes[i * 4] += wind * dt * 0.6;
        const ph = flakes[i * 4 + 3];
        const x = cam.x + wrap(flakes[i * 4] + Math.sin(time * 0.9 + ph) * 0.6, cam.x);
        const z = cam.z + wrap(flakes[i * 4 + 2] + Math.cos(time * 0.7 + ph) * 0.6, cam.z);
        snowPos.set([x, cam.y + y + LIFT, z], i * 3);
      }
      snowGeo.attributes.position.needsUpdate = true;
    }
  }

  // keep each drop in the box around the camera: drops are stored as world
  // offsets and folded back into [-W/2, W/2) around the camera
  function wrap(off, camC) {
    let v = (off - camC) % W;
    if (v < -W / 2) v += W;
    if (v >= W / 2) v -= W;
    return v;
  }

  return { setWeather, update, get current() { return current; } };
}
