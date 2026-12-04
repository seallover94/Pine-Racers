// Player profile: coins, cars, paint, upgrades. Signed-in players keep it on the
// server; guests keep it in this browser.
import { CARS, UPGRADES } from '../shared/cars.js';

const CAR_COST = { rally: 0, muscle: 600, buggy: 450, truck: 500 };
export { CAR_COST };

function guestDefault() {
  return { coins: 300, car: 'rally', paint: 'red', owned: { rally: { engine: 0, tyres: 0, brakes: 0 } } };
}

/** True on GitHub Pages (no server): single-player only, everything saved in this browser. */
export const STATIC = location.hostname.endsWith('github.io') || new URLSearchParams(location.search).has('offline');

export const account = {
  token: null,
  name: null,
  profile: guestDefault(),
  guestName: 'Guest' + Math.floor(Math.random() * 900 + 100),
};

function loadLocal() {
  try {
    const s = JSON.parse(localStorage.getItem('pinerush.account') || '{}');
    if (s.token) { account.token = s.token; account.name = s.name; }
    if (s.guest) account.profile = { ...guestDefault(), ...s.guest };
    if (s.guestName) account.guestName = s.guestName;
  } catch {}
}
function saveLocal() {
  try {
    const prev = JSON.parse(localStorage.getItem('pinerush.account') || '{}');
    const out = { ...prev, token: account.token, name: account.name, guestName: account.guestName };
    if (!account.token) out.guest = account.profile;
    localStorage.setItem('pinerush.account', JSON.stringify(out));
  } catch {}
}
loadLocal();

export function displayName() { return account.name || account.guestName; }
export function signedIn() { return !!account.token; }

async function call(path, body, method = body ? 'POST' : 'GET') {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(account.token ? { Authorization: 'Bearer ' + account.token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ')');
  return data;
}

export async function refreshProfile() {
  if (STATIC && account.token) { account.token = null; account.name = null; loadGuest(); }
  if (!account.token) return;
  try {
    const d = await call('/api/profile');
    account.name = d.name;
    account.profile = d.profile;
  } catch {
    // Session expired (server restarted): fall back to guest.
    account.token = null; account.name = null;
    loadGuest();
  }
  saveLocal();
}
function loadGuest() {
  try { const s = JSON.parse(localStorage.getItem('pinerush.account') || '{}'); account.profile = { ...guestDefault(), ...(s.guest || {}) }; }
  catch { account.profile = guestDefault(); }
}

export async function register(name, password) {
  const d = await call('/api/register', { name, password });
  account.token = d.token; account.name = d.name; account.profile = d.profile;
  saveLocal();
}
export async function login(name, password) {
  const d = await call('/api/login', { name, password });
  account.token = d.token; account.name = d.name; account.profile = d.profile;
  saveLocal();
}
export async function logout() {
  try { await call('/api/logout', {}); } catch {}
  account.token = null; account.name = null;
  loadGuest();
  saveLocal();
}
export function setGuestName(n) { account.guestName = n.slice(0, 16) || account.guestName; saveLocal(); }

export async function choose(car, paint) {
  const p = account.profile;
  if (car && p.owned[car]) p.car = car;
  if (paint) p.paint = paint;
  if (account.token) { try { const d = await call('/api/profile', { car: p.car, paint: p.paint }); account.profile = d.profile; } catch {} }
  saveLocal();
}

export async function buyCar(car) {
  const p = account.profile;
  if (account.token) { const d = await call('/api/buy', { kind: 'car', car }); account.profile = d.profile; }
  else {
    if (p.owned[car]) throw new Error('Already owned.');
    if (p.coins < CAR_COST[car]) throw new Error('Not enough coins.');
    p.coins -= CAR_COST[car];
    p.owned[car] = { engine: 0, tyres: 0, brakes: 0 };
  }
  saveLocal();
}

export async function buyUpgrade(car, upgrade) {
  const p = account.profile;
  if (account.token) { const d = await call('/api/buy', { kind: 'upgrade', car, upgrade }); account.profile = d.profile; }
  else {
    const lvl = p.owned[car]?.[upgrade] || 0;
    if (lvl >= 3) throw new Error('Already maxed.');
    const cost = UPGRADES[upgrade].cost[lvl];
    if (p.coins < cost) throw new Error('Not enough coins.');
    p.coins -= cost;
    p.owned[car][upgrade] = lvl + 1;
  }
  saveLocal();
}

export async function reward(place, racers) {
  const n = Math.max(1, racers), pl = Math.min(place, n);
  if (account.token) {
    try { const d = await call('/api/reward', { place: pl, racers: n }); account.profile = d.profile; return d.coins; } catch { return 0; }
  }
  const coins = Math.round(40 + (n > 1 ? (n - pl) / (n - 1) : 0.5) * 110);
  account.profile.coins += coins;
  saveLocal();
  return coins;
}

/** Personal best laps kept in this browser (used when there is no server). */
export function localBests() {
  try { return JSON.parse(localStorage.getItem('pinerush.bests') || '{}'); } catch { return {}; }
}
export function saveLocalBest(track, time, car) {
  const all = localBests();
  const prev = all[track];
  const improved = !prev || time < prev.time;
  if (improved) all[track] = { time, car, date: Date.now() };
  try { localStorage.setItem('pinerush.bests', JSON.stringify(all)); } catch {}
  return { improved, best: all[track] };
}
export async function getTimes(track) { return (await call('/api/times?track=' + track)).times; }
export async function postTime(track, time, car) { return call('/api/times', { track, time, car }); }

export function upgradesFor(car) { return account.profile.owned[car] || { engine: 0, tyres: 0, brakes: 0 }; }
export { CARS };
