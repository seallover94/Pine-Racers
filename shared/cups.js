// Cup series: three races in a row against the same seven AI drivers.
// Points after every race; the most points after the last race wins the cup.
// Shared by the browser (to run the cup) and the server (to pay the prize).

export const CUP_POINTS = [15, 12, 10, 8, 6, 4, 2, 1]; // for 1st .. 8th
export const CUP_LAPS = 3;

export const CUPS = {
  acorn: {
    name: 'Acorn Cup', desc: 'A gentle start. Easy AI, items on.',
    diff: 'easy', mode: 'items', tracks: ['pines', 'sawmill', 'canyon'], weather: ['clear', 'rain', 'clear'],
    prize: [900, 550, 350],
  },
  timber: {
    name: 'Timber Cup', desc: 'Medium AI that drifts the corners.',
    diff: 'medium', mode: 'items', tracks: ['sawmill', 'canyon', 'pines'], weather: ['fog', 'clear', 'night'],
    prize: [1500, 950, 600],
  },
  summit: {
    name: 'Summit Cup', desc: 'Hard AI and no items. Pure driving.',
    diff: 'hard', mode: 'pure', tracks: ['canyon', 'pines', 'sawmill'], weather: ['night', 'rain', 'snow'],
    prize: [2400, 1500, 900],
  },
};
export const CUP_IDS = Object.keys(CUPS);

export function cupPoints(place) {
  return CUP_POINTS[place - 1] || 0;
}

// Standings: most points first. Ties go to whoever did better in the last race.
// entries: [{ key, points, lastPlace }]
export function rankStandings(entries) {
  return [...entries].sort((a, b) => b.points - a.points || (a.lastPlace || 99) - (b.lastPlace || 99));
}

// The grid for the next race: the leader starts at the back (slot 7),
// last place starts on pole (slot 0).
export function nextGrid(standings) {
  return [...standings].reverse();
}
