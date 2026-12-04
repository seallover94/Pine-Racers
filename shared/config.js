// Shared game settings used by both the server and the browser.

export const GAME_NAME = 'Pine Rush';
export const MAX_PLAYERS = 8;
export const TICK_RATE = 30;        // server simulation steps per second
export const SNAPSHOT_RATE = 20;    // server snapshots per second
export const COUNTDOWN_MS = 3000;

// Real-ish car numbers: metres, seconds, kilograms.
//   maxSpeed  top speed (m/s)          accel  launch acceleration (m/s^2)
//   mu        tyre grip                 a / b  centre of mass to front / rear axle (m)
//   cgH       centre of mass height     steer  max steering angle (rad)
//   brake     braking deceleration      weight relative mass, used for bumping
export const CARS = {
  sports: {
    name: 'Red Fox', desc: 'Sporty and balanced. Easy to catch a slide.',
    mass: 1250, maxSpeed: 46, accel: 7.6, mu: 1.62, a: 1.2, b: 1.35, cgH: 0.48, steer: 0.56, brake: 13,
    weight: 1.0,
    stats: { speed: 4, accel: 4, handling: 4, weight: 3 },
    price: 1300, trait: { name: 'Launch Control', desc: 'Accelerates 20% harder. Back up to speed in no time after a hit.' },
    perk: { accel: 1.45 },
  },
  pickup: {
    name: 'Timber Ranger', desc: 'A big, heavy SUV. Stable, and wins every shoving match.',
    mass: 1800, maxSpeed: 43, accel: 6.4, mu: 1.52, a: 1.2, b: 1.35, cgH: 0.72, steer: 0.52, brake: 11,
    weight: 1.45,
    stats: { speed: 3, accel: 2, handling: 2, weight: 5 },
    price: 1600, trait: { name: 'Bulldozer', desc: 'Shakes off item hits twice as fast and ploughs through rough ground.' },
    perk: { spinRecover: 2, offroad: 0.3 },
  },
  wedge: {
    name: 'Golden Wedge', desc: 'Fastest in a straight line. Tail-happy in corners.',
    mass: 1350, maxSpeed: 49, accel: 6.8, mu: 1.55, a: 1.32, b: 1.18, cgH: 0.44, steer: 0.52, brake: 12.5,
    weight: 1.08,
    stats: { speed: 5, accel: 3, handling: 2, weight: 3 },
    price: 2400, trait: { name: 'Speed Demon', desc: 'The highest top speed, but drifts charge 15% slower.' },
    perk: { driftRate: 0.85 },
  },
  buggy: {
    name: 'Moss Kart', desc: 'A go-kart: light, grippy and quick off the line.',
    mass: 700, maxSpeed: 41, accel: 9.4, mu: 1.74, a: 0.6, b: 0.65, cgH: 0.4, steer: 0.6, brake: 14,
    weight: 0.7,
    stats: { speed: 2, accel: 5, handling: 5, weight: 1 },
    price: 1100, trait: { name: 'Mud Plugger', desc: 'Grass, dirt, sand and snow barely slow it down.' },
    perk: { offroad: 0.65 },
  },
  kart: {
    name: 'Blitz Kart', desc: 'A faster kart that trades a little grip for top speed.',
    mass: 650, maxSpeed: 43, accel: 9.0, mu: 1.68, a: 0.6, b: 0.65, cgH: 0.38, steer: 0.6, brake: 14,
    weight: 0.65,
    stats: { speed: 3, accel: 5, handling: 4, weight: 1 },
    price: 1500, trait: { name: 'Turbo Junkie', desc: 'Mini-turbos last 45% longer.' },
    perk: { turboLen: 1.45 },
  },
  formula: {
    name: 'Apex Racer', desc: 'Low, light open-wheeler. Fast and sharp, but gets pushed around.',
    mass: 900, maxSpeed: 50, accel: 8.0, mu: 1.74, a: 1.25, b: 1.35, cgH: 0.32, steer: 0.5, brake: 15,
    weight: 0.85,
    stats: { speed: 5, accel: 4, handling: 4, weight: 2 },
    price: 3000, trait: { name: 'Afterburner', desc: 'Every boost (pads, mini-turbos, mushrooms) pushes 15% harder.' },
    perk: { boostPow: 1.15 },
  },
  hatch: {
    name: 'Pocket Rocket', desc: 'Small hot hatch. Nimble and easy to drift.',
    mass: 1050, maxSpeed: 44, accel: 8.4, mu: 1.66, a: 1.1, b: 1.2, cgH: 0.5, steer: 0.58, brake: 13.5,
    weight: 0.9,
    stats: { speed: 3, accel: 4, handling: 4, weight: 2 },
    price: 900, trait: { name: 'Drift Charger', desc: 'Drifts charge 40% faster, so mini-turbos come sooner.' },
    perk: { driftRate: 1.4 },
  },
  retro: {
    name: 'Retro Racer', desc: 'A classic race car with a big rear wing. Quick on the straights.',
    mass: 1150, maxSpeed: 47, accel: 7.4, mu: 1.6, a: 1.25, b: 1.35, cgH: 0.45, steer: 0.54, brake: 12.5,
    weight: 1.0,
    stats: { speed: 4, accel: 3, handling: 3, weight: 3 },
    price: 2000, trait: { name: 'Pad Hopper', desc: 'Boost pads last 70% longer and push harder. Plan your line through them.' },
    perk: { padLen: 1.7, padPow: 1.15 },
  },
  coupe: {
    name: 'Pine Coupe', desc: 'An all-rounder with no weak spots.',
    mass: 1200, maxSpeed: 44.5, accel: 7.2, mu: 1.62, a: 1.2, b: 1.3, cgH: 0.5, steer: 0.56, brake: 13,
    weight: 1.05,
    stats: { speed: 3, accel: 3, handling: 3, weight: 3 },
    price: 0, trait: { name: 'Steady', desc: 'No tricks and no weak spots. A good car to learn on.' },
    perk: {},
  },
};
export const CAR_IDS = Object.keys(CARS);
// Is `key` really one of the entries of `obj`? (Plain lookups like CARS[name]
// are fooled by names such as "constructor" or "__proto__".)
export function has(obj, key) { return typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key); }
// Everyone starts with this car and buys the rest with coins from racing
export const STARTER_CAR = 'coupe';
// cars in the order of their price (cheapest first) for the garage
export const CAR_SHOP_ORDER = [...CAR_IDS].sort((a, b) => CARS[a].price - CARS[b].price);

// How grippy each surface is (mu = tyre grip multiplier, roll = rolling drag)
export const SURFACES = {
  road: { mu: 1, roll: 0.012 },
  bridge: { mu: 0.97, roll: 0.014 },
  boost: { mu: 1, roll: 0.012 },
  ramp: { mu: 0.95, roll: 0.02 },
  verge: { mu: 0.78, roll: 0.05 },
  dirt: { mu: 0.8, roll: 0.035 },
  wood: { mu: 0.88, roll: 0.02 },
  grass: { mu: 0.62, roll: 0.13 },
  snow: { mu: 0.7, roll: 0.03 },
  deepsnow: { mu: 0.55, roll: 0.16 },
  ice: { mu: 0.38, roll: 0.008 },
  water: { mu: 0.3, roll: 0.6 },
  sand: { mu: 0.6, roll: 0.12 },   // off the road in the desert
};

export const PAINT_COLORS = [
  '#d94f3d', '#e8833a', '#f2c14e', '#6cbf4a', '#2f9e6e',
  '#3fa7d6', '#3b5bdb', '#8e5bd9', '#e868a8', '#f4f1e8', '#4a4f57', '#8a5a3b',
];

export const ITEMS = {
  acorn:   { name: 'Turbo Acorn',      desc: 'A burst of speed.' },
  missile: { name: 'Pinecone Missile', desc: 'Homes in on the racer ahead.' },
  sap:     { name: 'Sap Puddle',       desc: 'Sticky trap dropped behind you.' },
  shield:  { name: 'Bark Shield',      desc: 'Blocks one hit.' },
  triple:  { name: 'Triple Acorns',    desc: 'Three bursts of speed, one per press.' },
  storm:   { name: 'Pine Storm',       desc: 'Slows down every racer ahead of you.' },
  woodpecker: { name: 'Woodpecker',    desc: 'A fast bird that hunts down whoever is in 1st place.' },
};
export const ITEM_IDS = Object.keys(ITEMS);

export const MODES = {
  items: 'Items',
  pure: 'Pure Racing',
};
export const LAP_OPTIONS = [1, 3, 5];
export const BOT_DIFFICULTY = {
  // skill = fraction of the safe corner speed the bot dares to use; drift = chance it drifts corners
  easy:   { name: 'Easy',   skill: 0.8,  mistakes: 0.6, itemDelay: [4, 9], drift: 0.25 },
  medium: { name: 'Medium', skill: 0.88, mistakes: 0.25, itemDelay: [2.5, 6], drift: 0.6 },
  hard:   { name: 'Hard',   skill: 0.97, mistakes: 0, itemDelay: [1.2, 3.5], drift: 1 },
};

export const BOT_NAMES = [
  'Mossy', 'Twig', 'Bramble', 'Fern', 'Pip', 'Hazel', 'Rowan', 'Thistle',
  'Birch', 'Clover', 'Juniper', 'Sorrel', 'Willow', 'Nettle',
];

// Pick an item; rank goes 0 (1st place) .. 1 (last place)
export function rollItem(rank, rnd = Math.random) {
  // the further back you are, the better the item
  const w = {
    acorn: 0.18 + 0.5 * rank,
    missile: 0.08 + 0.45 * rank,
    sap: 0.5 - 0.35 * rank,
    shield: 0.22 + 0.15 * rank,
    triple: Math.max(0, rank - 0.25) * 0.55,
    storm: Math.max(0, rank - 0.5) * 0.45,
    woodpecker: Math.max(0, rank - 0.2) * 0.3,
  };
  let total = 0;
  for (const k in w) total += w[k];
  let r = rnd() * total;
  for (const k in w) { r -= w[k]; if (r <= 0) return k; }
  return 'acorn';
}

export function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export function formatTime(ms) {
  if (ms == null || !isFinite(ms)) return '--:--.---';
  ms = Math.max(0, Math.round(ms));
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${m}:${String(s).padStart(2, '0')}.${String(r).padStart(3, '0')}`;
}

// ---- garage upgrades, bought with coins earned by racing ----
export const UPGRADES = {
  engine: { name: 'Engine', desc: 'More power: harder acceleration and a higher top speed.', costs: [400, 900, 1800] },
  tyres:  { name: 'Tyres',  desc: 'Stickier rubber: more grip in corners and quicker drifts.', costs: [300, 750, 1500] },
  brakes: { name: 'Brakes', desc: 'Bigger brakes: stop later for the corners.', costs: [250, 600, 1200] },
};
export const UPGRADE_IDS = Object.keys(UPGRADES);
export const UPGRADE_MAX = 3;
// Turns upgrade levels { engine, tyres, brakes } into physics multipliers
export function upgradeMods(lv = {}) {
  return {
    power: 1 + 0.05 * (lv.engine | 0),
    grip: 1 + 0.035 * (lv.tyres | 0),
    brake: 1 + 0.1 * (lv.brakes | 0),
  };
}
// Coins for a race result: more for a better place, a bigger field and more laps
export function raceReward(place, field, laps) {
  const base = [0, 300, 220, 170, 130, 105, 85, 70, 60][place] || 50;
  const fieldMul = 0.5 + 0.5 * Math.min(8, Math.max(1, field)) / 8;
  const lapMul = Math.min(5, Math.max(1, laps)) / 3;
  return Math.round(base * fieldMul * lapMul);
}

// ---- car style from the garage: accent paint, wheels, race number ----
export const WHEEL_STYLES = { stock: 'Stock', classic: 'Classic', racing: 'Racing', dark: 'Dark', chunky: 'Chunky' };
export function cleanStyle(s) {
  const out = { accent: null, wheels: 'stock', number: 0 };
  if (!s || typeof s !== 'object') return out;
  if (typeof s.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(s.accent)) out.accent = s.accent.toLowerCase();
  if (has(WHEEL_STYLES, s.wheels)) out.wheels = s.wheels;
  const n = Number(s.number);
  if (Number.isInteger(n) && n >= 0 && n <= 99) out.number = n;
  return out;
}
// A random look for a computer driver
export function randomStyle(rnd = Math.random) {
  const wheels = Object.keys(WHEEL_STYLES);
  return {
    accent: rnd() < 0.5 ? PAINT_COLORS[Math.floor(rnd() * PAINT_COLORS.length)] : null,
    wheels: wheels[Math.floor(rnd() * wheels.length)],
    number: rnd() < 0.7 ? 1 + Math.floor(rnd() * 99) : 0,
  };
}
