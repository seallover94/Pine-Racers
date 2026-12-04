// Low-poly car models. Every car faces +z, origin on the ground at its centre.
import * as THREE from 'three';

function m(style, color, extra = {}) {
  if (style === 'detailed') return new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.25, ...extra });
  return new THREE.MeshLambertMaterial({ color, flatShading: true, ...extra });
}
function box(w, h, l, mat, x = 0, y = 0, z = 0) {
  const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), mat);
  b.position.set(x, y, z);
  return b;
}
/** A wedge: box with the top front edge pulled back (windscreens, hoods). */
function wedge(w, h, l, frontInset, backInset, mat, x = 0, y = 0, z = 0) {
  const g = new THREE.BoxGeometry(w, h, l);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    if (p.getY(i) > 0) {
      if (p.getZ(i) > 0) p.setZ(i, p.getZ(i) - frontInset);
      else p.setZ(i, p.getZ(i) + backInset);
    }
  }
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, mat);
  mesh.position.set(x, y, z);
  return mesh;
}

const LAYOUT = {
  rally: { wheelR: 0.42, track: 0.86, base: 1.32, cockpit: [0.38, 1.18, 0.05] },
  muscle: { wheelR: 0.44, track: 0.9, base: 1.5, cockpit: [0.4, 1.05, -0.35] },
  buggy: { wheelR: 0.52, track: 0.92, base: 1.25, cockpit: [0.0, 1.45, -0.1] },
  truck: { wheelR: 0.56, track: 0.94, base: 1.5, cockpit: [0.4, 1.6, 0.55] },
};

export function buildCar(carId, paint, style = 'lowpoly') {
  const L = LAYOUT[carId] || LAYOUT.rally;
  const car = new THREE.Group();
  const body = new THREE.Group(); // tilts/rolls separately from wheels
  car.add(body);
  const paintM = m(style, paint);
  const dark = m(style, 0x23262b);
  const glass = m(style, 0x1c2a38, { transparent: true, opacity: 0.75 });
  const chrome = m(style, 0xc9ced6);
  const light = new THREE.MeshBasicMaterial({ color: 0xfff6d0 });
  const tail = new THREE.MeshBasicMaterial({ color: 0xff3b2f });
  const y0 = L.wheelR;

  if (carId === 'muscle') {
    body.add(box(2.05, 0.55, 4.6, paintM, 0, y0 + 0.2, 0));
    body.add(wedge(1.7, 0.5, 1.9, 0.6, 0.45, glass, 0, y0 + 0.72, -0.45));
    body.add(box(1.72, 0.06, 1.0, paintM, 0, y0 + 0.98, -0.5));
    body.add(box(0.7, 0.18, 1.2, dark, 0, y0 + 0.55, 1.3)); // hood scoop
    body.add(box(0.35, 0.02, 4.62, m(style, 0xf4f4f4), -0.35, y0 + 0.48, 0));
    body.add(box(0.35, 0.02, 4.62, m(style, 0xf4f4f4), 0.35, y0 + 0.48, 0));
    body.add(box(2.1, 0.22, 0.3, dark, 0, y0 - 0.02, 2.3));
    body.add(box(2.0, 0.1, 0.4, dark, 0, y0 + 0.62, -2.15)); // ducktail
  } else if (carId === 'buggy') {
    body.add(box(1.5, 0.45, 3.2, paintM, 0, y0 + 0.05, 0));
    body.add(wedge(1.4, 0.4, 1.1, 0.5, 0, paintM, 0, y0 + 0.45, 1.0));
    body.add(box(0.9, 0.5, 0.9, dark, 0, y0 + 0.5, -0.1)); // seat
    const cage = m(style, 0x30343a);
    for (const s of [-1, 1]) {
      body.add(box(0.1, 1.1, 0.1, cage, s * 0.65, y0 + 0.85, 0.45));
      body.add(box(0.1, 1.1, 0.1, cage, s * 0.65, y0 + 0.85, -0.75));
      body.add(box(0.1, 0.1, 1.3, cage, s * 0.65, y0 + 1.38, -0.15));
    }
    body.add(box(1.4, 0.1, 0.1, cage, 0, y0 + 1.38, 0.45));
    body.add(box(1.4, 0.1, 0.1, cage, 0, y0 + 1.38, -0.75));
    body.add(box(1.0, 0.45, 0.8, dark, 0, y0 + 0.35, -1.35)); // engine
  } else if (carId === 'truck') {
    body.add(box(2.1, 0.75, 5.0, paintM, 0, y0 + 0.35, 0));
    body.add(wedge(2.0, 0.85, 2.0, 0.45, 0, glass, 0, y0 + 1.15, 0.45));
    body.add(box(2.0, 0.08, 1.55, paintM, 0, y0 + 1.6, 0.2));
    body.add(box(2.0, 0.5, 2.0, dark, 0, y0 + 0.95, -1.45)); // bed
    body.add(box(1.8, 0.1, 1.8, m(style, 0x6b4a2f), 0, y0 + 1.15, -1.45)); // logs in the bed
    for (let i = 0; i < 3; i++) {
      const log = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 2.2, 6), m(style, 0x8a6240));
      log.rotation.x = Math.PI / 2;
      log.position.set(-0.5 + i * 0.5, y0 + 1.4, -1.4);
      body.add(log);
    }
    body.add(box(2.15, 0.3, 0.3, chrome, 0, y0 + 0.1, 2.5));
  } else {
    // rally hatchback
    body.add(box(1.95, 0.6, 4.1, paintM, 0, y0 + 0.25, 0));
    body.add(wedge(1.75, 0.65, 2.3, 0.55, 0.2, glass, 0, y0 + 0.86, -0.35));
    body.add(box(1.76, 0.06, 1.5, paintM, 0, y0 + 1.2, -0.45));
    body.add(box(1.9, 0.1, 0.45, paintM, 0, y0 + 1.25, -1.9)); // spoiler
    for (const s of [-1, 1]) body.add(box(0.1, 0.35, 0.1, dark, s * 0.8, y0 + 1.05, -1.9));
    body.add(box(0.9, 0.04, 4.12, m(style, 0xffffff), 0, y0 + 0.56, 0));
    body.add(box(2.0, 0.22, 0.25, dark, 0, y0 - 0.02, 2.05));
  }
  // Lights
  const front = { muscle: 2.31, buggy: 1.61, truck: 2.51, rally: 2.06 }[carId] || 2.06;
  const back = -front;
  for (const s of [-1, 1]) {
    body.add(box(0.4, 0.16, 0.05, light, s * 0.68, y0 + 0.3, front));
    body.add(box(0.4, 0.14, 0.05, tail, s * 0.68, y0 + 0.32, back));
  }

  // Wheels
  const wheels = [];
  const tyreGeo = new THREE.CylinderGeometry(L.wheelR, L.wheelR, 0.38, 10);
  tyreGeo.rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(L.wheelR * 0.55, L.wheelR * 0.55, 0.4, 6);
  hubGeo.rotateZ(Math.PI / 2);
  for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const pivot = new THREE.Group(); // steering
    pivot.position.set(sx * L.track, L.wheelR, sz * L.base);
    const spin = new THREE.Group();
    spin.add(new THREE.Mesh(tyreGeo, dark));
    spin.add(new THREE.Mesh(hubGeo, chrome));
    pivot.add(spin);
    car.add(pivot);
    wheels.push({ pivot, spin, front: sz > 0, x: sx * L.track, z: sz * L.base });
  }

  // Cockpit: dashboard, wheel and pillars, only shown in cockpit view.
  const cockpit = new THREE.Group();
  const [cx, cy, cz] = L.cockpit;
  const dashM = m(style, 0x2a2d33);
  // Dashboard top sits ~0.3m below eye level, about 0.9m ahead.
  cockpit.add(box(1.8, 0.3, 0.6, dashM, 0, cy - 0.45, cz + 1.0));
  const hoodLip = box(1.8, 0.05, 0.15, m(style, 0x1d1f23), 0, cy - 0.29, cz + 0.72);
  cockpit.add(hoodLip);
  const gauges = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.11), new THREE.MeshBasicMaterial({ color: 0x2b7fa0 }));
  gauges.position.set(cx, cy - 0.33, cz + 0.76);
  gauges.rotation.set(-0.5, Math.PI, 0);
  cockpit.add(gauges);
  const wheel = new THREE.Group();
  wheel.add(new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.022, 6, 16), dashM));
  wheel.add(box(0.3, 0.03, 0.02, dashM));
  wheel.add(box(0.03, 0.15, 0.02, dashM, 0, -0.075, 0));
  wheel.position.set(cx, cy - 0.38, cz + 0.58);
  wheel.rotation.x = -0.45;
  cockpit.add(wheel);
  if (carId !== 'buggy') {
    const pil = m(style, 0x1d1f23);
    for (const s of [-1, 1]) {
      const p = box(0.06, 0.8, 0.06, pil, s * 0.86, cy, cz + 0.85);
      p.rotation.x = -0.55;
      cockpit.add(p);
    }
    cockpit.add(box(1.75, 0.05, 0.1, pil, 0, cy + 0.33, cz + 0.62));
  }
  // The outer body is hidden in cockpit view, so the cockpit carries its own hood.
  const hoodTop = { rally: y0 + 0.56, muscle: y0 + 0.5, truck: y0 + 0.74, buggy: y0 + 0.66 }[carId] || y0 + 0.56;
  const hoodLen = front - (cz + 1.3);
  if (hoodLen > 0.2) cockpit.add(box(1.9, 0.06, hoodLen, paintM, 0, Math.min(hoodTop, cy - 0.35), cz + 1.3 + hoodLen / 2));
  cockpit.visible = false;
  car.add(cockpit);

  // Shadow blob for low-poly mode (cheap, always looks grounded).
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 4.6), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false }));
  blob.rotation.x = -Math.PI / 2;
  blob.position.y = 0.04;
  car.add(blob);

  car.traverse((o) => { if (o.isMesh && o !== blob) o.castShadow = true; });

  return {
    group: car, body, wheels, cockpit, steeringWheel: wheel, blob,
    wheelR: L.wheelR,
    cockpitEye: new THREE.Vector3(cx, cy, cz),
    hoodEye: new THREE.Vector3(0, ({ truck: 2.1, buggy: 1.85 }[carId] || 1.55), front - 1.2),
    rear: [new THREE.Vector3(L.track, 0.15, -L.base - 0.1), new THREE.Vector3(-L.track, 0.15, -L.base - 0.1)],
    exhaust: new THREE.Vector3(0.5, y0 + 0.05, back - 0.1),
    setPaint(color) { paintM.color.setHex(color); },
  };
}
