// Daily challenges: three a day, the same for everyone (picked from the date),
// shared by the browser (to show and check them) and the server (to pay out).
import { CARS, CAR_IDS } from './config.js';
import { TRACK_LIST } from './track.js';

// Par lap for the Time Trial challenge on each track (ms)
const PAR = { pines: 72000, sawmill: 86000, canyon: 76000 };

// Today's date (UTC) as YYYY-MM-DD
export function todayKey(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

function seeded(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  // mix well so neighbouring dates give very different days
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  h ^= h >>> 16;
  if (!h) h = 1;
  return () => {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
    return ((h >>> 0) % 100000) / 100000;
  };
}

const fmt = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// Each template makes a challenge from the day's random numbers.
// A challenge: { id, text, reward, test(stats) }
// stats (one finished race): { kind: 'online'|'offline'|'tt', track, car, place, field, bestLap,
//   turbos: [_, blue, orange, purple], driftTime, fences, itemHits }
const TEMPLATES = [
  (r) => {
    const t = TRACK_LIST[Math.floor(r() * TRACK_LIST.length)];
    return { kind: 'win-' + t.id, text: `Win a race on ${t.name}`, reward: 300,
      test: (s) => s.kind !== 'tt' && s.track === t.id && s.place === 1 && s.field >= 4 };
  },
  (r) => {
    const id = CAR_IDS[Math.floor(r() * CAR_IDS.length)];
    return { kind: 'podium-' + id, text: `Finish in the top 3 with the ${CARS[id].name}`, reward: 250,
      test: (s) => s.kind !== 'tt' && s.car === id && s.place <= 3 && s.field >= 4 };
  },
  (r) => {
    const n = 1 + Math.floor(r() * 3);
    return { kind: 'purple' + n, text: `Fire ${n} purple mini-turbo${n > 1 ? 's' : ''} in one race`, reward: 200 + n * 50,
      test: (s) => (s.turbos?.[3] || 0) >= n };
  },
  (r) => {
    const n = 8 + Math.floor(r() * 8);
    return { kind: 'turbos' + n, text: `Fire ${n} mini-turbos in one race`, reward: 200,
      test: (s) => (s.turbos || []).slice(1).reduce((a, b) => a + (b || 0), 0) >= n };
  },
  (r) => {
    const n = 3 + Math.floor(r() * 6);
    return { kind: 'fences' + n, text: `Smash ${n} fence sections in one race`, reward: 150,
      test: (s) => (s.fences || 0) >= n };
  },
  (r) => {
    const t = TRACK_LIST[Math.floor(r() * TRACK_LIST.length)];
    const par = PAR[t.id] || 80000;
    return { kind: 'tt-' + t.id, text: `Set a Time Trial lap under ${fmt(par)} on ${t.name}`, reward: 300,
      test: (s) => s.kind === 'tt' && s.track === t.id && s.bestLap && s.bestLap < par };
  },
  (r) => {
    const n = 2 + Math.floor(r() * 3);
    return { kind: 'hits' + n, text: `Hit rivals with ${n} items in one race`, reward: 250,
      test: (s) => (s.itemHits || 0) >= n };
  },
  (r) => {
    const n = 25 + Math.floor(r() * 5) * 5;
    return { kind: 'drift' + n, text: `Drift for ${n} seconds in one race`, reward: 200,
      test: (s) => (s.driftTime || 0) >= n };
  },
];

// The day's three challenges (different kinds)
export function dailyChallenges(day = todayKey()) {
  const r = seeded('pine-rush-' + day);
  const order = TEMPLATES.map((t, i) => [r(), i]).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
  return order.slice(0, 3).map((i, n) => {
    const c = TEMPLATES[i](r);
    return { ...c, id: day + ':' + n };
  });
}
