// Computer drivers. The actual driving lives in driver.js; this adds
// personality: lane choice, small mistakes, drifting and difficulty.
// Runs on the server for online races and in the browser for offline ones.
import { BOT_DIFFICULTY } from './config.js';
import { driveInput } from './driver.js';

export function createBotBrain(diffKey, rnd = Math.random) {
  const diff = Object.prototype.hasOwnProperty.call(BOT_DIFFICULTY, diffKey) ? BOT_DIFFICULTY[diffKey] : BOT_DIFFICULTY.medium;
  return {
    diff,
    baseSkill: diff.skill * (0.98 + rnd() * 0.04),
    skill: diff.skill,
    lane: (rnd() - 0.5) * 6,
    laneTarget: 0,
    laneTimer: 0,
    stuck: 0,
    itemAt: 0,
    wobble: 0,
    drifty: rnd() < (diff.drift || 0), // this one drifts the corners for mini-turbos
    dt: 1 / 30,
  };
}

// Returns an input object for stepKart. `rubber` scales the skill a little
// to keep races close.
export function botInput(k, brain, track, dt, rubber = 1, rnd = Math.random) {
  brain.dt = dt;
  brain.laneTimer -= dt;
  if (brain.laneTimer <= 0) {
    brain.laneTarget = (rnd() - 0.5) * 8;
    brain.laneTimer = 2 + rnd() * 4;
  }
  brain.lane += (brain.laneTarget - brain.lane) * Math.min(1, dt * 0.7);
  brain.skill = brain.baseSkill * rubber;
  const input = driveInput(k, track, brain);
  // easier bots wobble a bit now and then (never mid-drift: that would spin them)
  if (brain.diff.mistakes > 0 && !k.drift) {
    brain.wobble -= dt;
    if (brain.wobble < -4 - rnd() * 8 && rnd() < brain.diff.mistakes) brain.wobble = 0.5;
    if (brain.wobble > 0) input.steer += Math.sin(brain.wobble * 14) * 0.5;
  }
  return input;
}
