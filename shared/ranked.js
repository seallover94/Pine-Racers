// Ranked online racing: a skill rating that goes up when you beat other
// players and down when they beat you (Elo, done for every pair of players
// in the race). Bots never count. Shared by the server and the browser.

export const START_RATING = 1000;
export const PLACEMENT_GAMES = 3;     // your tier shows after this many ranked races
export const MIN_RANKED_PLAYERS = 2;  // real players needed for a ranked race

export const TIERS = [
  { id: 'bronze',   name: 'Bronze',   min: 0,    color: '#d0884a' },
  { id: 'silver',   name: 'Silver',   min: 1100, color: '#d3d9e0' },
  { id: 'gold',     name: 'Gold',     min: 1250, color: '#f4c94e' },
  { id: 'platinum', name: 'Platinum', min: 1400, color: '#7fe0d6' },
  { id: 'diamond',  name: 'Diamond',  min: 1550, color: '#9fb8ff' },
];

export function tierOf(rating) {
  let t = TIERS[0];
  for (const x of TIERS) if (rating >= x.min) t = x;
  return t;
}

// Champion: above Diamond. Only the top 10 rated players who are at least
// Diamond hold it, so it's always a race to stay in. Lose your place in the
// top 10 (or drop below Diamond) and you go back to Diamond.
export const CHAMPION = { id: 'champion', name: 'Champion', min: 1550, color: '#ffd24a', slots: 10 };

// rank: your position on the ranked leaderboard (1 = best), or 0 if not on it
export function isChampion(rating, games, rank) {
  return (games || 0) >= PLACEMENT_GAMES && rank >= 1 && rank <= CHAMPION.slots && rating >= CHAMPION.min;
}

// The tier to show for a player: Champion, or their rating tier
export function tierFor(rating, games, rank) {
  return isChampion(rating, games, rank) ? CHAMPION : tierOf(rating);
}

// Fixed rules so every ranked race is fair: no garage upgrades, arcade
// handling, items on, 3 laps, a random track and random weather.
export const RANKED_RULES = { mode: 'items', laps: 3, bots: true, diff: 'medium', weather: 'random' };

// entries: [{ key, rating, games, place }] (place among the real players, 1 = best)
// Returns { key: change } (whole numbers). New players move faster.
export function rateRace(entries) {
  const out = {};
  const n = entries.length;
  if (n < MIN_RANKED_PLAYERS) return out;
  for (const a of entries) {
    const K = (a.games || 0) < 10 ? 48 : 32;
    let sum = 0;
    for (const b of entries) {
      if (a === b) continue;
      const expected = 1 / (1 + Math.pow(10, (b.rating - a.rating) / 400));
      const score = a.place < b.place ? 1 : a.place > b.place ? 0 : 0.5;
      sum += score - expected;
    }
    out[a.key] = Math.round((K * sum) / (n - 1));
  }
  return out;
}
