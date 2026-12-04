// Car models, paints and upgrades.

export const CARS = {
  rally: {
    id: 'rally', name: 'Pine Rally', blurb: 'Balanced all-rounder. Easy to drift.',
    maxSpeed: 41, accel: 15, handling: 2.05, grip: 9, brake: 30, weight: 1.0, driftCharge: 1.05,
  },
  muscle: {
    id: 'muscle', name: 'Ridge Muscle', blurb: 'Huge top speed, slow to turn.',
    maxSpeed: 45, accel: 13.5, handling: 1.8, grip: 8, brake: 27, weight: 1.25, driftCharge: 0.95,
  },
  buggy: {
    id: 'buggy', name: 'Moss Buggy', blurb: 'Snappy acceleration and sharp steering.',
    maxSpeed: 38.5, accel: 18, handling: 2.3, grip: 10, brake: 32, weight: 0.8, driftCharge: 1.1,
  },
  truck: {
    id: 'truck', name: 'Timber Truck', blurb: 'Heavy and stable. Shrugs off bumps and hits.',
    maxSpeed: 40, accel: 13, handling: 1.85, grip: 11, brake: 28, weight: 1.6, driftCharge: 0.95,
  },
};
export const CAR_IDS = Object.keys(CARS);

export const PAINTS = [
  { id: 'red', name: 'Ember Red', color: 0xd8382b },
  { id: 'orange', name: 'Sunset', color: 0xf08a24 },
  { id: 'yellow', name: 'Pollen', color: 0xf2c230 },
  { id: 'green', name: 'Pine', color: 0x2f8a46 },
  { id: 'teal', name: 'Glacier', color: 0x1fa3a8 },
  { id: 'blue', name: 'Lake Blue', color: 0x2b62d8 },
  { id: 'purple', name: 'Dusk', color: 0x7a46c8 },
  { id: 'white', name: 'Snowcap', color: 0xeef1f4 },
  { id: 'black', name: 'Charcoal', color: 0x2a2c30 },
];

export const UPGRADES = {
  engine: { name: 'Engine', desc: 'Top speed and acceleration', cost: [150, 350, 700] },
  tyres: { name: 'Tyres', desc: 'Steering and grip', cost: [120, 300, 600] },
  brakes: { name: 'Brakes', desc: 'Stopping power', cost: [80, 200, 420] },
};

/** Final stats for a car with upgrade levels (0-3 each). */
export function carStats(carId, upgrades = {}, applyUpgrades = true) {
  const base = CARS[carId] || CARS.rally;
  const e = applyUpgrades ? upgrades.engine || 0 : 0;
  const t = applyUpgrades ? upgrades.tyres || 0 : 0;
  const b = applyUpgrades ? upgrades.brakes || 0 : 0;
  return {
    ...base,
    maxSpeed: base.maxSpeed * (1 + 0.035 * e),
    accel: base.accel * (1 + 0.07 * e),
    handling: base.handling * (1 + 0.045 * t),
    grip: base.grip * (1 + 0.08 * t),
    brake: base.brake * (1 + 0.15 * b),
  };
}

/** Stat bars for the garage, 0..1. */
export function statBars(stats) {
  return {
    speed: (stats.maxSpeed - 35) / 14,
    accel: (stats.accel - 11) / 10,
    handling: (stats.handling - 1.6) / 1.0,
    weight: (stats.weight - 0.6) / 1.2,
  };
}
