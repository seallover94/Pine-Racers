// Player accounts: kept in a SQLite database (see db.js), passwords hashed
// with scrypt. Everything a player earns goes through here, and anything the
// browser reports (offline races, time trials, challenges) is checked against
// a "race ticket" the server handed out when that race started.
import crypto from 'node:crypto';
import { CARS, PAINT_COLORS, UPGRADES, UPGRADE_MAX, LAP_OPTIONS, COUNTDOWN_MS, raceReward, cleanStyle, STARTER_CAR, has } from '../shared/config.js';
import { TRACK_DEFS, getTrack } from '../shared/track.js';
import { dailyChallenges, todayKey } from '../shared/challenges.js';
import { CUPS, CUP_LAPS } from '../shared/cups.js';
import { START_RATING, PLACEMENT_GAMES, rateRace, isChampion } from '../shared/ranked.js';
import { nameProblem } from '../shared/moderation.js';
import { Store } from './db.js';
import { fail, passwordProblem, withHashSlot } from './security.js';

const SESSION_DAYS = 30;
const MAX_SESSIONS = 10;               // devices signed in at once per account
const DAILY_OFFLINE_COINS = 4000;      // most coins a day from races the browser runs
const TICKET_LIFE = 2 * 3600 * 1000;   // a race must be finished within 2 hours of starting it
const RESULT_LIFE = 30 * 60 * 1000;    // a daily challenge can use a race from the last 30 minutes

// The fastest a lap could ever be driven: the lap length at 70 m/s (252 km/h,
// faster than any car with every boost). Real laps are far slower.
export function minLapMs(trackId) {
  return (getTrack(trackId).length / 70) * 1000;
}

export class Accounts {
  // store: an opened Store (SQLite) or FirestoreStore; a folder path opens SQLite there
  constructor(store) {
    this.store = typeof store === 'string' ? new Store(store) : store;
    const moved = this.store.migrateJson();
    if (moved) console.log(`  Moved ${moved} accounts from users.json into the database.`);
    this.users = this.store.loadUsers();          // key: lowercase username (no prototype, so no "__proto__" tricks)
    this.sessions = this.store.loadSessions();    // key: sha256(token)
    this.saved = new Map();                       // key -> JSON last written, to write only what changed
    this.savedAt = new Map();                     // key -> when this server last wrote it
    for (const [k, u] of Object.entries(this.users)) { upgradeOld(u); this.saved.set(k, JSON.stringify(u)); }
    this.saveTimer = null;
    this.attempts = new Map();     // ip -> failed logins
    this.userFails = new Map();    // account -> failed logins (stops slow guessing from many addresses)
    this.tickets = new Map();      // race tickets
    this.recent = new Map();       // account -> recent race results, for daily challenges
    this.lastClaim = new Map();    // account -> when the last offline race was paid (races can't overlap)
    this.cupRuns = new Map();      // account:cup -> which cup races were finished
    // a copy of the database every day
    this.backupNow();
    setInterval(() => this.backupNow(), 3600 * 1000).unref();
  }

  backupNow() {
    try { const f = this.store.backup(); if (f) console.log('  Backup saved:', f); } catch (e) { console.error('Backup failed:', e.message); }
  }

  // ---------------------------------------------------------------- saving
  save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.flush(); }, 300);
  }

  flush() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    const changed = [];
    for (const [k, u] of Object.entries(this.users)) {
      const json = JSON.stringify(u);
      if (this.saved.get(k) !== json) changed.push([k, json]);
    }
    try {
      this.store.saveUsers(changed);
      const now = Date.now();
      for (const [k, json] of changed) { this.saved.set(k, json); this.savedAt.set(k, now); }
    } catch (e) {
      console.error('Saving accounts failed (will retry):', e.message);
      this.save();
    }
  }

  // (returns a promise with Firestore: wait for it so the last saves land)
  close() { this.flush(); return this.store.close(); }

  // When the game runs on more than one server for a moment (Cloud Run while
  // a new version starts), an account can change on the other one. Signing
  // in picks up the newest copy from the database. (SQLite has one server, so
  // there is nothing to do.)
  async refreshUser(key) {
    if (!this.store.fetchUser || !this.users[key]) return;
    // changes here that aren't saved yet always win: never swap them for an older copy
    if (JSON.stringify(this.users[key]) !== this.saved.get(key)) return;
    const fresh = await this.store.fetchUser(key);
    if (!fresh || JSON.stringify(this.users[key]) !== this.saved.get(key)) return;
    const json = JSON.stringify(fresh.user);
    if (json === this.saved.get(key)) return;
    if (fresh.updated > (this.savedAt.get(key) || 0)) {
      upgradeOld(fresh.user);
      this.users[key] = fresh.user;
      this.saved.set(key, JSON.stringify(fresh.user));
      this.savedAt.set(key, fresh.updated);
    }
  }

  // ---------------------------------------------------------------- sign in
  rateLimited(ip) {
    const a = this.attempts.get(ip);
    return a && a.until > Date.now() && a.count >= 8;
  }

  noteFailure(map, id, limit, minutes) {
    const now = Date.now();
    let a = map.get(id);
    if (!a || a.until < now) a = { count: 0, until: now + minutes * 60 * 1000 };
    a.count++;
    map.set(id, a);
    return a.count >= limit;
  }

  async register(username, password, ip = '') {
    username = String(username || '').trim();
    password = String(password || '');
    if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) fail('Username must be 3-16 letters, numbers or _');
    if (/^(__proto__|constructor|prototype|tostring|valueof|hasownproperty)$/i.test(username)) fail('That name is reserved');
    const bad = nameProblem(username);
    if (bad) fail(bad);
    const pwBad = passwordProblem(password, username);
    if (pwBad) fail(pwBad);
    const key = username.toLowerCase();
    if (this.users[key]) fail('That username is taken');
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = await withHashSlot(() => scrypt(password, salt));
    if (this.users[key]) fail('That username is taken'); // (someone else took it while hashing)
    this.users[key] = {
      username,
      salt, hash,
      created: Date.now(),
      car: STARTER_CAR,
      owned: [STARTER_CAR], // more cars are bought in the garage
      rating: START_RATING, rankedGames: 0, rankedWins: 0,
      color: PAINT_COLORS[Math.floor(Math.random() * PAINT_COLORS.length)],
      stats: { races: 0, wins: 0, podiums: 0, bestRaceLap: null },
      tt: Object.create(null), // per track: { bestLap, bestTotal }
      coins: 500,
      upgrades: Object.create(null), // per car: { engine, tyres, brakes } levels 0..3
    };
    this.flush();
    this.store.audit('register', key, { ip });
    return this.createSession(key);
  }

  async login(username, password, ip = '') {
    if (this.rateLimited(ip)) fail('Too many tries. Wait a few minutes.');
    const key = String(username || '').trim().toLowerCase().slice(0, 32);
    const locked = this.userFails.get(key);
    if (locked && locked.until > Date.now() && locked.count >= 20) fail('Too many wrong passwords for this account. Wait 15 minutes.');
    const u = this.users[key];
    // Hash anyway so timing doesn't reveal whether the user exists
    const hash = await withHashSlot(() => scrypt(String(password || '').slice(0, 200), u ? u.salt : 'nosalt-nosalt-nosalt'));
    if (!u || !safeEqual(hash, u.hash)) {
      this.noteFailure(this.attempts, ip, 8, 10);
      if (u) this.noteFailure(this.userFails, key, 20, 15);
      this.store.audit('login-fail', u ? key : null, { ip });
      fail('Wrong username or password');
    }
    const ban = this.store.getBan(key);
    if (ban) fail(banMessage(ban));
    this.userFails.delete(key);
    return this.createSession(key);
  }

  createSession(key) {
    const token = crypto.randomBytes(32).toString('base64url');
    const expires = Date.now() + SESSION_DAYS * 864e5;
    const h = sha256(token);
    this.sessions[h] = { user: key, expires };
    this.store.putSession(h, key, expires);
    // keep only the newest few sessions for an account
    const mine = Object.entries(this.sessions).filter(([, s]) => s.user === key).sort((a, b) => b[1].expires - a[1].expires);
    for (const [oh] of mine.slice(MAX_SESSIONS)) { delete this.sessions[oh]; this.store.deleteSession(oh); }
    return { token, profile: this.profile(key) };
  }

  logout(token) {
    const h = sha256(String(token || ''));
    delete this.sessions[h];
    this.store.deleteSession(h);
  }

  // Returns the user key for a valid token, or null (also null when banned)
  check(token) {
    if (!token || typeof token !== 'string' || token.length > 100) return null;
    const s = this.sessions[sha256(token)];
    if (!s || s.expires < Date.now() || !this.users[s.user]) return null;
    if (this.store.getBan(s.user)) return null;
    return s.user;
  }

  isBanned(key) { return !!this.store.getBan(key); }

  // ---------------------------------------------------------------- moderation
  ban(key, reason, days = null) {
    const until = days ? Date.now() + days * 864e5 : null;
    this.store.ban(key, reason, until);
    this.rankCache = null; // banned players leave the leaderboard
    for (const [h, s] of Object.entries(this.sessions)) if (s.user === key) delete this.sessions[h];
    this.store.deleteUserSessions(key);
    this.store.audit('ban', key, { reason, days });
  }
  report(reporter, target, reason, context) { this.store.report(reporter, target, reason, context); }

  // ---------------------------------------------------------------- profile
  profile(key) {
    const u = this.users[key];
    if (!u) return null;
    return { username: u.username, car: u.car, color: u.color, style: cleanStyle(u.style), stats: u.stats, tt: u.tt, coins: u.coins, owned: u.owned, cups: u.cups || {}, rating: u.rating, rankedGames: u.rankedGames, rankedWins: u.rankedWins, rankedRank: this.rankOf(key), champion: this.isChampion(key), upgrades: u.upgrades, daily: u.daily || null, tutorialDone: !!u.tutorialDone };
  }

  setRide(key, car, color, style) {
    const u = this.users[key];
    if (!u) return;
    if (style) u.style = cleanStyle(style);
    if (this.owns(key, car)) u.car = car;
    if (/^#[0-9a-fA-F]{6}$/.test(color)) u.color = color.toLowerCase();
    this.save();
  }

  // ---------------------------------------------------------------- earning
  // coins from races the browser runs are capped per day
  payOffline(u, coins) {
    const day = todayKey();
    if (!u.earn || u.earn.day !== day) u.earn = { day, coins: 0 };
    const pay = Math.max(0, Math.min(coins, DAILY_OFFLINE_COINS - u.earn.coins));
    u.earn.coins += pay;
    u.coins += pay;
    return pay;
  }

  noteResult(key, r) {
    const list = (this.recent.get(key) || []).filter((x) => Date.now() - x.at < RESULT_LIFE);
    list.push({ ...r, at: Date.now(), dailyUsed: false });
    this.recent.set(key, list.slice(-10));
  }

  // An online race result: the server referee saw this race, so it's trusted.
  recordRace(key, place, bestLap, trackId, field = 8, laps = 3) {
    const u = this.users[key];
    if (!u) return 0;
    const coins = raceReward(place, field, laps);
    u.coins += coins;
    u.stats.races++;
    if (place === 1) u.stats.wins++;
    if (place <= 3) u.stats.podiums++;
    if (bestLap && (u.stats.bestRaceLap == null || bestLap < u.stats.bestRaceLap)) u.stats.bestRaceLap = bestLap;
    this.noteResult(key, { kind: 'online', track: trackId, place, field });
    this.save();
    return coins;
  }

  // A race that runs in the browser (against the AI, time trial, a cup race)
  // asks for a ticket first. Rewards are only paid against a ticket.
  startRace(key, b) {
    if (!this.users[key]) fail('Please sign in again.');
    const kind = b.kind === 'tt' ? 'tt' : 'offline';
    const track = String(b.track || '');
    if (!has(TRACK_DEFS, track)) fail('Unknown track');
    let laps = kind === 'tt' ? 3 : Number(b.laps);
    if (!LAP_OPTIONS.includes(laps)) fail('Unknown race length');
    const field = kind === 'tt' ? 1 : Math.max(1, Math.min(8, Number(b.field) | 0));
    let cup = null, cupRace = null;
    if (kind === 'offline' && b.cup != null) {
      cup = String(b.cup); cupRace = Number(b.cupRace) | 0;
      if (!has(CUPS, cup) || CUPS[cup].tracks[cupRace] !== track) fail('Unknown cup race');
      laps = CUP_LAPS;
    }
    const id = crypto.randomBytes(18).toString('base64url');
    this.tickets.set(id, { key, kind, track, laps, field, cup, cupRace, at: Date.now(), used: false });
    // drop old tickets
    for (const [tid, t] of this.tickets) if (Date.now() - t.at > TICKET_LIFE) this.tickets.delete(tid);
    const mine = [...this.tickets.entries()].filter(([, t]) => t.key === key && !t.used);
    for (const [tid] of mine.slice(0, Math.max(0, mine.length - 6))) this.tickets.delete(tid);
    return id;
  }

  // Finds a ticket that can pay out now, or explains why not
  useTicket(key, id, kind) {
    const t = this.tickets.get(String(id || ''));
    if (!t || t.key !== key || t.kind !== kind) fail('That race was not started properly. No reward this time.');
    if (t.used) fail('That race has already been paid');
    const now = Date.now();
    if (now - t.at > TICKET_LIFE) fail('That race took too long');
    // two races can't be run at the same time
    if (t.at < (this.lastClaim.get(key) || 0)) fail('That race overlapped another one');
    return t;
  }

  rewardOffline(key, ticketId, place) {
    const u = this.users[key];
    if (!u) fail('Please sign in again.');
    const t = this.useTicket(key, ticketId, 'offline');
    const elapsed = Date.now() - t.at;
    if (elapsed < COUNTDOWN_MS + t.laps * minLapMs(t.track)) {
      this.store.audit('too-fast', key, { track: t.track, laps: t.laps, elapsed });
      fail('That race was impossibly fast');
    }
    t.used = true;
    this.lastClaim.set(key, Date.now());
    place = Math.max(1, Math.min(t.field, place | 0));
    const coins = t.field > 1 ? this.payOffline(u, raceReward(place, t.field, t.laps)) : 0;
    u.stats.races++;
    if (t.field > 1 && place === 1) u.stats.wins++;
    if (t.field > 1 && place <= 3) u.stats.podiums++;
    this.noteResult(key, { kind: 'offline', track: t.track, place, field: t.field });
    if (t.cup) {
      const ck = key + ':' + t.cup;
      const run = this.cupRuns.get(ck);
      const fresh = !run || Date.now() - run.at > TICKET_LIFE || t.cupRace === 0;
      const r = fresh ? { at: Date.now(), done: [] } : run;
      if (!r.done.includes(t.cupRace)) r.done.push(t.cupRace);
      this.cupRuns.set(ck, r);
    }
    this.save();
    return coins;
  }

  // A finished daily challenge. The race it was done in must be one the
  // server knows about (from the last 30 minutes), its basic facts must
  // match, and each race can finish only one challenge.
  claimDaily(key, id, stats) {
    const u = this.users[key];
    if (!u) fail('Please sign in again.');
    const day = String(id || '').split(':')[0];
    const today = todayKey(), yesterday = todayKey(Date.now() - 864e5);
    if (day !== today && day !== yesterday) fail('That challenge has expired');
    const ch = dailyChallenges(day).find((c) => c.id === id);
    if (!ch) fail('Unknown challenge');
    if (!stats || typeof stats !== 'object' || !ch.test(stats)) fail('Challenge not completed');
    const race = (this.recent.get(key) || []).slice().reverse().find((r) => !r.dailyUsed && Date.now() - r.at < RESULT_LIFE &&
      r.kind === stats.kind && r.track === stats.track && (r.kind === 'tt' || (r.place === stats.place && r.field === stats.field)));
    if (!race) fail('No race on record for that challenge');
    if (!u.daily || u.daily.day !== today) u.daily = { day: today, claimed: [] };
    if (u.daily.claimed.includes(id)) return 0;
    race.dailyUsed = true;
    u.daily.claimed.push(id);
    u.coins += ch.reward;
    this.save();
    return ch.reward;
  }

  // Finishing the tutorial pays once
  tutorialDone(key) {
    const u = this.users[key];
    if (!u) fail('Please sign in again.');
    if (u.tutorialDone) return 0;
    u.tutorialDone = true;
    u.coins += 200;
    this.save();
    return 200;
  }

  // A finished cup: all three of its races must have been paid in the last
  // two hours. Pays the prize for a top-3 finish and keeps the best trophy.
  cupFinish(key, cupId, place) {
    const u = this.users[key];
    if (!u) fail('Please sign in again.');
    if (!has(CUPS, cupId)) fail('Unknown cup');
    const cup = CUPS[cupId];
    const ck = key + ':' + cupId;
    const run = this.cupRuns.get(ck);
    if (!run || Date.now() - run.at > TICKET_LIFE || cup.tracks.some((_, i) => !run.done.includes(i))) fail('Finish all three cup races first');
    this.cupRuns.delete(ck);
    place = Math.max(1, Math.min(8, place | 0));
    u.cups ||= {};
    if (!u.cups[cupId] || place < u.cups[cupId]) u.cups[cupId] = place;
    const coins = this.payOffline(u, cup.prize[place - 1] || 0);
    this.save();
    return coins;
  }

  // A finished ranked race. list: [{ key, place }] with places among the real
  // players. Returns { key: { before, after, delta } }.
  applyRanked(list) {
    const entries = list.filter((e) => this.users[e.key]).map((e) => ({ key: e.key, place: e.place, rating: this.users[e.key].rating, games: this.users[e.key].rankedGames }));
    const deltas = rateRace(entries);
    const champBefore = Object.fromEntries(entries.map((e) => [e.key, this.isChampion(e.key)]));
    const out = {};
    for (const e of entries) {
      const u = this.users[e.key];
      const delta = deltas[e.key] || 0;
      out[e.key] = { before: u.rating, after: Math.max(0, u.rating + delta), delta };
      u.rating = out[e.key].after;
      u.rankedGames++;
      if (e.place === 1) u.rankedWins++;
    }
    this.rankCache = null; // positions changed
    for (const e of entries) {
      out[e.key].rank = this.rankOf(e.key);
      out[e.key].championBefore = champBefore[e.key];
      out[e.key].champion = this.isChampion(e.key);
    }
    this.save();
    return out;
  }

  // Everyone who has finished their placement races, best rating first (ties:
  // more ranked races first). Kept for a few seconds between changes.
  rankedOrder() {
    if (this.rankCache && Date.now() - this.rankCache.at < 10000) return this.rankCache.list;
    const list = Object.entries(this.users)
      .filter(([k, u]) => u.rankedGames >= PLACEMENT_GAMES && !this.store.getBan(k))
      .sort((a, b) => b[1].rating - a[1].rating || b[1].rankedGames - a[1].rankedGames || a[0].localeCompare(b[0]))
      .map(([k]) => k);
    this.rankCache = { at: Date.now(), list };
    return list;
  }

  // your place on the ranked leaderboard (1 = best), 0 if not placed yet
  rankOf(key) { return this.rankedOrder().indexOf(key) + 1; }

  isChampion(key) {
    const u = this.users[key];
    return !!u && isChampion(u.rating, u.rankedGames, this.rankOf(key));
  }

  // The top players (who have finished placements), with Champions marked
  rankedLeaderboard(n = 20) {
    return this.rankedOrder().slice(0, n).map((k, i) => {
      const u = this.users[k];
      return { rank: i + 1, username: u.username, rating: u.rating, games: u.rankedGames, wins: u.rankedWins, color: u.color, champion: isChampion(u.rating, u.rankedGames, i + 1) };
    });
  }

  owns(key, car) {
    const u = this.users[key];
    return !!(u && has(CARS, car) && u.owned.includes(car));
  }

  buyCar(key, car) {
    const u = this.users[key];
    if (!u) fail('Please sign in again.');
    if (!has(CARS, car)) fail('Unknown car');
    if (u.owned.includes(car)) fail('You already own this car');
    const cost = CARS[car].price;
    if (u.coins < cost) fail(`You need ${cost - u.coins} more coins`);
    u.coins -= cost;
    u.owned.push(car);
    u.car = car; // drive it straight away
    this.save();
  }

  buyUpgrade(key, car, part) {
    const u = this.users[key];
    if (!u) fail('Please sign in again.');
    if (!has(CARS, car) || !has(UPGRADES, part)) fail('Unknown upgrade');
    if (!u.owned.includes(car)) fail('Buy this car first');
    const lv = ((u.upgrades[car] ||= { engine: 0, tyres: 0, brakes: 0 })[part]) | 0;
    if (lv >= UPGRADE_MAX) fail('Already fully upgraded');
    const cost = UPGRADES[part].costs[lv];
    if (u.coins < cost) fail(`You need ${cost - u.coins} more coins`);
    u.coins -= cost;
    u.upgrades[car][part] = lv + 1;
    this.save();
  }

  // A time-trial run. Checked against its ticket: the run can't be faster
  // than the real time since it started, no lap can beat the fastest
  // possible lap, and three laps can't add up to less than three best laps.
  recordTimeTrial(key, ticketId, bestLap, total) {
    const u = this.users[key];
    if (!u) fail('Please sign in again.');
    const t = this.useTicket(key, ticketId, 'tt');
    const elapsed = Date.now() - t.at;
    const minLap = minLapMs(t.track);
    if (!(validMs(bestLap) && validMs(total)) || bestLap < minLap || total < 3 * bestLap - 50 || total > elapsed + 1000) {
      this.store.audit('tt-rejected', key, { track: t.track, bestLap, total, elapsed });
      fail('That time could not be checked, so it was not saved');
    }
    t.used = true;
    this.lastClaim.set(key, Date.now());
    const rec = (u.tt[t.track] ||= { bestLap: null, bestTotal: null });
    let improved = false;
    if (rec.bestLap == null || bestLap < rec.bestLap) { rec.bestLap = Math.round(bestLap); improved = true; }
    if (rec.bestTotal == null || total < rec.bestTotal) { rec.bestTotal = Math.round(total); improved = true; }
    this.payOffline(u, 60); // a small reward for every finished run
    this.noteResult(key, { kind: 'tt', track: t.track, place: 1, field: 1 });
    this.save();
    return improved;
  }

  leaderboard(trackId, limit = 10) {
    if (!has(TRACK_DEFS, trackId)) return [];
    return Object.entries(this.users)
      .filter(([k, u]) => u.tt[trackId]?.bestLap != null && !this.store.getBan(k))
      .map(([, u]) => u)
      .sort((a, b) => a.tt[trackId].bestLap - b.tt[trackId].bestLap)
      .slice(0, limit)
      .map((u) => ({ username: u.username, bestLap: u.tt[trackId].bestLap, bestTotal: u.tt[trackId].bestTotal, car: u.car, color: u.color }));
  }
}

// older saves: fill in anything added since
function upgradeOld(u) {
  if (u.tt && 'bestLap' in u.tt) u.tt = { pines: { bestLap: u.tt.bestLap, bestTotal: u.tt.bestTotal } };
  if (!u.tt) u.tt = {};
  if (typeof u.coins !== 'number') u.coins = 500;
  if (!u.upgrades) u.upgrades = {};
  if (!Array.isArray(u.owned)) u.owned = [...new Set([STARTER_CAR, has(CARS, u.car) ? u.car : STARTER_CAR])];
  if (typeof u.rating !== 'number') u.rating = START_RATING;
  u.rankedGames ||= 0;
  u.rankedWins ||= 0;
  // nested maps without prototypes, so odd keys can't reach Object's own properties
  u.tt = Object.assign(Object.create(null), u.tt);
  u.upgrades = Object.assign(Object.create(null), u.upgrades);
}

function banMessage(b) {
  const until = b.until ? ` until ${new Date(b.until).toISOString().slice(0, 10)}` : '';
  return `This account is banned${until}.${b.reason ? ' Reason: ' + b.reason : ''}`;
}

function validMs(ms) { return typeof ms === 'number' && isFinite(ms) && ms > 0 && ms < 3600000; }

function scrypt(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, key) => (err ? reject(err) : resolve(key.toString('hex'))));
  });
}

function safeEqual(a, b) {
  const x = Buffer.from(a, 'hex'), y = Buffer.from(b, 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
