// Player accounts: stored in data/users.json, passwords hashed with scrypt.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CARS, PAINT_COLORS, UPGRADES, UPGRADE_MAX, raceReward, cleanStyle, STARTER_CAR } from '../shared/config.js';
import { TRACK_DEFS, DEFAULT_TRACK } from '../shared/track.js';
import { dailyChallenges, todayKey } from '../shared/challenges.js';
import { CUPS } from '../shared/cups.js';
import { START_RATING, rateRace } from '../shared/ranked.js';

const SESSION_DAYS = 30;

export class Accounts {
  constructor(dataDir) {
    this.dir = dataDir;
    this.file = path.join(dataDir, 'users.json');
    this.sessFile = path.join(dataDir, 'sessions.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this.users = readJson(this.file, {});       // key: lowercase username
    this.sessions = readJson(this.sessFile, {}); // key: sha256(token)
    this.saveTimer = null;
    this.attempts = new Map(); // ip -> { count, until }
    // drop expired sessions
    const now = Date.now();
    for (const [k, s] of Object.entries(this.sessions)) if (s.expires < now) delete this.sessions[k];
    // older saves had one set of time-trial records (Whispering Pines)
    for (const u of Object.values(this.users)) {
      if (u.tt && 'bestLap' in u.tt) u.tt = { pines: { bestLap: u.tt.bestLap, bestTotal: u.tt.bestTotal } };
      if (!u.tt) u.tt = {};
      if (typeof u.coins !== 'number') u.coins = 500; // a little to start the garage with
      if (!u.upgrades) u.upgrades = {};
      // cars are bought now: older accounts keep the starter and the car they were driving
      if (!Array.isArray(u.owned)) u.owned = [...new Set([STARTER_CAR, CARS[u.car] ? u.car : STARTER_CAR])];
      // ranked racing
      if (typeof u.rating !== 'number') u.rating = START_RATING;
      u.rankedGames ||= 0;
      u.rankedWins ||= 0;
    }
  }

  save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      writeJsonAtomic(this.file, this.users);
      writeJsonAtomic(this.sessFile, this.sessions);
    }, 300);
  }

  flush() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    writeJsonAtomic(this.file, this.users);
    writeJsonAtomic(this.sessFile, this.sessions);
  }

  rateLimited(ip) {
    const a = this.attempts.get(ip);
    return a && a.until > Date.now() && a.count >= 8;
  }

  noteFailure(ip) {
    const now = Date.now();
    let a = this.attempts.get(ip);
    if (!a || a.until < now) a = { count: 0, until: now + 10 * 60 * 1000 };
    a.count++;
    this.attempts.set(ip, a);
  }

  async register(username, password) {
    username = String(username || '').trim();
    password = String(password || '');
    if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) throw new Error('Username must be 3-16 letters, numbers or _');
    if (password.length < 6 || password.length > 100) throw new Error('Password must be at least 6 characters');
    const key = username.toLowerCase();
    if (this.users[key]) throw new Error('That username is taken');
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = await scrypt(password, salt);
    this.users[key] = {
      username,
      salt, hash,
      created: Date.now(),
      car: STARTER_CAR,
      owned: [STARTER_CAR], // more cars are bought in the garage
      rating: START_RATING, rankedGames: 0, rankedWins: 0,
      color: PAINT_COLORS[Math.floor(Math.random() * PAINT_COLORS.length)],
      stats: { races: 0, wins: 0, podiums: 0, bestRaceLap: null },
      tt: {}, // per track: { bestLap, bestTotal }
      coins: 500,
      upgrades: {}, // per car: { engine, tyres, brakes } levels 0..3
    };
    this.save();
    return this.createSession(key);
  }

  async login(username, password, ip) {
    if (this.rateLimited(ip)) throw new Error('Too many tries. Wait a few minutes.');
    const key = String(username || '').trim().toLowerCase();
    const u = this.users[key];
    // Hash anyway so timing doesn't reveal whether the user exists
    const hash = await scrypt(String(password || ''), u ? u.salt : 'nosalt-nosalt-nosalt');
    if (!u || !safeEqual(hash, u.hash)) {
      this.noteFailure(ip);
      throw new Error('Wrong username or password');
    }
    return this.createSession(key);
  }

  createSession(key) {
    const token = crypto.randomBytes(32).toString('base64url');
    this.sessions[sha256(token)] = { user: key, expires: Date.now() + SESSION_DAYS * 864e5 };
    this.save();
    return { token, profile: this.profile(key) };
  }

  logout(token) {
    delete this.sessions[sha256(String(token || ''))];
    this.save();
  }

  // Returns the user key for a valid token, or null
  check(token) {
    if (!token) return null;
    const s = this.sessions[sha256(String(token))];
    if (!s || s.expires < Date.now() || !this.users[s.user]) return null;
    return s.user;
  }

  profile(key) {
    const u = this.users[key];
    if (!u) return null;
    return { username: u.username, car: u.car, color: u.color, style: cleanStyle(u.style), stats: u.stats, tt: u.tt, coins: u.coins, owned: u.owned, cups: u.cups || {}, rating: u.rating, rankedGames: u.rankedGames, rankedWins: u.rankedWins, upgrades: u.upgrades, daily: u.daily || null, tutorialDone: !!u.tutorialDone };
  }

  setRide(key, car, color, style) {
    const u = this.users[key];
    if (!u) return;
    if (style) u.style = cleanStyle(style);
    if (this.owns(key, car)) u.car = car;
    if (/^#[0-9a-fA-F]{6}$/.test(color)) u.color = color.toLowerCase();
    this.save();
  }

  // An online race result. Returns the coins earned.
  recordRace(key, place, bestLap, trackId, field = 8, laps = 3) { // eslint-disable-line no-unused-vars
    const u = this.users[key];
    if (!u) return 0;
    const coins = raceReward(place, field, laps);
    u.coins += coins;
    u.stats.races++;
    if (place === 1) u.stats.wins++;
    if (place <= 3) u.stats.podiums++;
    if (bestLap && (u.stats.bestRaceLap == null || bestLap < u.stats.bestRaceLap)) u.stats.bestRaceLap = bestLap;
    this.save();
    return coins;
  }

  // An offline race against the computer. The browser runs these races, so
  // the reward is capped by how quickly races can really be finished.
  rewardOffline(key, place, field, laps) {
    const u = this.users[key];
    if (!u) throw new Error('Please sign in again.');
    place = Math.max(1, Math.min(8, place | 0));
    field = Math.max(1, Math.min(8, field | 0));
    laps = Math.max(1, Math.min(5, laps | 0));
    const now = Date.now();
    const minGap = laps * 25000;
    if (u.lastReward && now - u.lastReward < minGap) return 0;
    u.lastReward = now;
    const coins = field > 1 ? raceReward(place, field, laps) : 0;
    u.coins += coins;
    u.stats.races++;
    if (field > 1 && place === 1) u.stats.wins++;
    if (field > 1 && place <= 3) u.stats.podiums++;
    this.save();
    return coins;
  }

  // A finished daily challenge. The race stats are checked against the
  // challenge again here, only today's (or yesterday's, for races that
  // ended just after midnight) count, and each pays once.
  claimDaily(key, id, stats) {
    const u = this.users[key];
    if (!u) throw new Error('Please sign in again.');
    const day = String(id || '').split(':')[0];
    const today = todayKey(), yesterday = todayKey(Date.now() - 864e5);
    if (day !== today && day !== yesterday) throw new Error('That challenge has expired');
    const ch = dailyChallenges(day).find((c) => c.id === id);
    if (!ch) throw new Error('Unknown challenge');
    if (!stats || typeof stats !== 'object' || !ch.test(stats)) throw new Error('Challenge not completed');
    if (!u.daily || u.daily.day !== today) u.daily = { day: today, claimed: [] };
    if (u.daily.claimed.includes(id)) return 0;
    u.daily.claimed.push(id);
    u.coins += ch.reward;
    this.save();
    return ch.reward;
  }

  // Finishing the tutorial pays once
  tutorialDone(key) {
    const u = this.users[key];
    if (!u) throw new Error('Please sign in again.');
    if (u.tutorialDone) return 0;
    u.tutorialDone = true;
    u.coins += 200;
    this.save();
    return 200;
  }

  // A finished cup: pays the prize for a top-3 finish and keeps your best
  // trophy per cup. Returns the coins paid.
  cupFinish(key, cupId, place) {
    const u = this.users[key];
    if (!u) throw new Error('Please sign in again.');
    const cup = CUPS[cupId];
    if (!cup) throw new Error('Unknown cup');
    place = Math.max(1, Math.min(8, place | 0));
    // a cup is three races, so it can't really be finished faster than this
    const now = Date.now();
    if (u.lastCup && now - u.lastCup < 150000) return 0;
    u.lastCup = now;
    u.cups ||= {};
    if (!u.cups[cupId] || place < u.cups[cupId]) u.cups[cupId] = place;
    const coins = cup.prize[place - 1] || 0;
    u.coins += coins;
    this.save();
    return coins;
  }

  // A finished ranked race. list: [{ key, place }] with places among the real
  // players. Returns { key: { before, after, delta } }.
  applyRanked(list) {
    const entries = list.filter((e) => this.users[e.key]).map((e) => ({ key: e.key, place: e.place, rating: this.users[e.key].rating, games: this.users[e.key].rankedGames }));
    const deltas = rateRace(entries);
    const out = {};
    for (const e of entries) {
      const u = this.users[e.key];
      const delta = deltas[e.key] || 0;
      out[e.key] = { before: u.rating, after: Math.max(0, u.rating + delta), delta };
      u.rating = out[e.key].after;
      u.rankedGames++;
      if (e.place === 1) u.rankedWins++;
    }
    this.save();
    return out;
  }

  rankedLeaderboard(n = 20) {
    return Object.values(this.users)
      .filter((u) => u.rankedGames > 0)
      .sort((a, b) => b.rating - a.rating)
      .slice(0, n)
      .map((u) => ({ username: u.username, rating: u.rating, games: u.rankedGames, wins: u.rankedWins, color: u.color }));
  }

  owns(key, car) {
    const u = this.users[key];
    return !!(u && CARS[car] && u.owned.includes(car));
  }

  buyCar(key, car) {
    const u = this.users[key];
    if (!u) throw new Error('Please sign in again.');
    if (!CARS[car]) throw new Error('Unknown car');
    if (u.owned.includes(car)) throw new Error('You already own this car');
    const cost = CARS[car].price;
    if (u.coins < cost) throw new Error(`You need ${cost - u.coins} more coins`);
    u.coins -= cost;
    u.owned.push(car);
    u.car = car; // drive it straight away
    this.save();
  }

  buyUpgrade(key, car, part) {
    const u = this.users[key];
    if (!u) throw new Error('Please sign in again.');
    if (!CARS[car] || !UPGRADES[part]) throw new Error('Unknown upgrade');
    if (!u.owned.includes(car)) throw new Error('Buy this car first');
    const lv = ((u.upgrades[car] ||= { engine: 0, tyres: 0, brakes: 0 })[part]) | 0;
    if (lv >= UPGRADE_MAX) throw new Error('Already fully upgraded');
    const cost = UPGRADES[part].costs[lv];
    if (u.coins < cost) throw new Error(`You need ${cost - u.coins} more coins`);
    u.coins -= cost;
    u.upgrades[car][part] = lv + 1;
    this.save();
  }

  recordTimeTrial(key, trackId, bestLap, total) {
    const u = this.users[key];
    if (!u || !TRACK_DEFS[trackId]) return false;
    const rec = (u.tt[trackId] ||= { bestLap: null, bestTotal: null });
    let improved = false;
    if (valid(bestLap) && (rec.bestLap == null || bestLap < rec.bestLap)) { rec.bestLap = Math.round(bestLap); improved = true; }
    if (valid(total) && (rec.bestTotal == null || total < rec.bestTotal)) { rec.bestTotal = Math.round(total); improved = true; }
    if (valid(total)) { u.coins += 60; this.save(); } // a small reward for every finished run
    if (improved) this.save();
    return improved;
  }

  leaderboard(trackId, limit = 10) {
    return Object.values(this.users)
      .filter((u) => u.tt[trackId]?.bestLap != null)
      .sort((a, b) => a.tt[trackId].bestLap - b.tt[trackId].bestLap)
      .slice(0, limit)
      .map((u) => ({ username: u.username, bestLap: u.tt[trackId].bestLap, bestTotal: u.tt[trackId].bestTotal, car: u.car, color: u.color }));
  }
}

// A lap faster than 15 seconds is impossible on this track
function valid(ms) { return typeof ms === 'number' && isFinite(ms) && ms > 15000 && ms < 3600000; }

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

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJsonAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}
