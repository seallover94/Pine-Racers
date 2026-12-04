// An offline race against the computer, run right here in the browser.
// It looks just like the online connection to the race code (on / send /
// serverNow), but the referee (RaceSim) runs locally on a clock that stops
// while the game is paused.
import { RaceSim } from '/shared/race-sim.js';
import { TICK_RATE } from '/shared/config.js';

export class LocalNet {
  // settings: { mode, laps, bots, botCount, diff, track }
  // me: { name, car, color }
  constructor(settings, me, { loadMs = 600 } = {}) {
    this.local = true;
    this.handlers = new Map();
    this.queue = [];
    this.clockMs = 0;          // our own race clock
    this.wall = performance.now();
    this.paused = false;
    this.client = { me: true };
    this.sim = new RaceSim(settings, [{ client: this.client, ...me }], {
      now: () => this.clockMs,
      sendTo: (c, msg) => this.queue.push(msg),
      broadcast: (msg, except) => { if (except !== this.client) this.queue.push(msg); },
      onEnd: (results) => { this.ended = true; this.queue.push({ t: 'results', results }); },
      onRecord: null,
    }, { loadMs });
    this.timer = setInterval(() => this.tick(), 1000 / TICK_RATE);
  }

  // the raceStart message (with your racer id) the referee made
  takeStart() {
    const i = this.queue.findIndex((m) => m.t === 'raceStart');
    return i >= 0 ? this.queue.splice(i, 1)[0].race : null;
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(fn);
    return () => this.handlers.get(type)?.delete(fn);
  }

  emit(type, msg) {
    const set = this.handlers.get(type);
    if (set) for (const fn of [...set]) fn(msg);
  }

  tick() {
    const now = performance.now();
    const dt = Math.min(100, now - this.wall);
    this.wall = now;
    if (!this.paused) {
      this.clockMs += dt;
      if (!this.ended) this.sim.tick();
    }
    const q = this.queue;
    this.queue = [];
    for (const m of q) this.emit(m.t, m);
  }

  send(msg) {
    if (msg.t === 'leave') return;
    this.sim.handle(this.client, msg);
  }

  serverNow() {
    // between ticks, run the clock on smoothly (unless paused)
    return this.paused ? this.clockMs : this.clockMs + Math.min(100, performance.now() - this.wall);
  }

  setPaused(p) {
    if (p === this.paused) return;
    this.tick();
    this.paused = p;
  }

  dispose() {
    clearInterval(this.timer);
    this.handlers.clear();
    this.queue = [];
  }
}
