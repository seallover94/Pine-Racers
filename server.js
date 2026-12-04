// Pine Rush server: static files, accounts, leaderboards and online race rooms.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------------------------------------------------------------- storage
function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8')); } catch { return fallback; }
}
const saveTimers = {};
function saveJson(file, data) {
  clearTimeout(saveTimers[file]);
  saveTimers[file] = setTimeout(() => {
    const tmp = path.join(DATA_DIR, file + '.tmp');
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
    fs.renameSync(tmp, path.join(DATA_DIR, file));
  }, 200);
}
const accounts = loadJson('accounts.json', {}); // name(lower) -> { name, salt, hash, profile, created }
const times = loadJson('times.json', {});       // trackId -> [{ name, time, car, date }]
const sessions = new Map();                      // token -> nameLower

const TRACKS = ['pines', 'sawmill'];
const CAR_IDS = ['rally', 'muscle', 'buggy', 'truck'];
const MIN_LAP = { pines: 35, sawmill: 33 }; // anything quicker is not a real lap

function defaultProfile() {
  return { coins: 300, car: 'rally', paint: 'red', upgrades: {}, owned: { rally: { engine: 0, tyres: 0, brakes: 0 } } };
}

// ---------------------------------------------------------------- auth
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
}
const attempts = new Map(); // ip -> { count, until, first }
function rateLimited(ip) {
  const a = attempts.get(ip);
  const now = Date.now();
  if (!a) return false;
  if (a.until && a.until > now) return Math.ceil((a.until - now) / 1000);
  if (now - a.first > 10 * 60 * 1000) { attempts.delete(ip); return false; }
  return false;
}
function noteFailure(ip) {
  const now = Date.now();
  const a = attempts.get(ip) || { count: 0, first: now, until: 0 };
  a.count++;
  if (a.count >= 5) { a.until = now + Math.min(15 * 60, 30 * 2 ** (a.count - 5)) * 1000; }
  attempts.set(ip, a);
}
function validName(n) { return typeof n === 'string' && /^[A-Za-z0-9_\- ]{3,16}$/.test(n.trim()); }

function newSession(lower) {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, lower);
  return token;
}
function userFromReq(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  const lower = sessions.get(token);
  return lower && accounts[lower] ? accounts[lower] : null;
}

// ---------------------------------------------------------------- http helpers
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}
function serveFile(res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
}
function clientIp(req) { return req.socket.remoteAddress || 'unknown'; }

function sanitizeProfile(p) {
  const out = defaultProfile();
  if (!p || typeof p !== 'object') return out;
  if (CAR_IDS.includes(p.car)) out.car = p.car;
  if (typeof p.paint === 'string' && p.paint.length < 20) out.paint = p.paint;
  return out;
}

// ---------------------------------------------------------------- API
const UPGRADE_COST = { engine: [150, 350, 700], tyres: [120, 300, 600], brakes: [80, 200, 420] };
const CAR_COST = { rally: 0, muscle: 600, buggy: 450, truck: 500 };

async function api(req, res, url) {
  const ip = clientIp(req);
  const route = url.pathname;

  if (route === '/api/register' && req.method === 'POST') {
    const wait = rateLimited(ip);
    if (wait) return send(res, 429, { error: `Too many attempts. Try again in ${wait}s.` });
    const { name, password } = await readBody(req);
    if (!validName(name)) return send(res, 400, { error: 'Name must be 3-16 letters, numbers, spaces, - or _.' });
    if (typeof password !== 'string' || password.length < 6 || password.length > 100) return send(res, 400, { error: 'Password must be at least 6 characters.' });
    const lower = name.trim().toLowerCase();
    if (accounts[lower]) { noteFailure(ip); return send(res, 409, { error: 'That name is taken.' }); }
    const salt = crypto.randomBytes(16).toString('hex');
    accounts[lower] = { name: name.trim(), salt, hash: hashPassword(password, salt), profile: defaultProfile(), created: Date.now() };
    saveJson('accounts.json', accounts);
    return send(res, 200, { token: newSession(lower), name: accounts[lower].name, profile: accounts[lower].profile });
  }

  if (route === '/api/login' && req.method === 'POST') {
    const wait = rateLimited(ip);
    if (wait) return send(res, 429, { error: `Too many attempts. Try again in ${wait}s.` });
    const { name, password } = await readBody(req);
    const lower = typeof name === 'string' ? name.trim().toLowerCase() : '';
    const acc = accounts[lower];
    const ok = acc && typeof password === 'string' &&
      crypto.timingSafeEqual(Buffer.from(hashPassword(password, acc.salt), 'hex'), Buffer.from(acc.hash, 'hex'));
    if (!ok) { noteFailure(ip); return send(res, 401, { error: 'Wrong name or password.' }); }
    attempts.delete(ip);
    return send(res, 200, { token: newSession(lower), name: acc.name, profile: acc.profile });
  }

  if (route === '/api/logout' && req.method === 'POST') {
    const h = req.headers.authorization || '';
    sessions.delete(h.slice(7));
    return send(res, 200, { ok: true });
  }

  if (route === '/api/profile') {
    const user = userFromReq(req);
    if (!user) return send(res, 401, { error: 'Not signed in.' });
    if (req.method === 'GET') return send(res, 200, { name: user.name, profile: user.profile });
    if (req.method === 'POST') {
      // Only cosmetic choices come from the client; coins and upgrades are server-side.
      const body = await readBody(req);
      const p = user.profile;
      if (CAR_IDS.includes(body.car) && p.owned[body.car]) p.car = body.car;
      if (typeof body.paint === 'string' && body.paint.length < 20) p.paint = body.paint;
      saveJson('accounts.json', accounts);
      return send(res, 200, { profile: p });
    }
  }

  if (route === '/api/buy' && req.method === 'POST') {
    const user = userFromReq(req);
    if (!user) return send(res, 401, { error: 'Not signed in.' });
    const { kind, car, upgrade } = await readBody(req);
    const p = user.profile;
    if (kind === 'car') {
      if (!CAR_IDS.includes(car)) return send(res, 400, { error: 'Unknown car.' });
      if (p.owned[car]) return send(res, 400, { error: 'Already owned.' });
      if (p.coins < CAR_COST[car]) return send(res, 400, { error: 'Not enough coins.' });
      p.coins -= CAR_COST[car];
      p.owned[car] = { engine: 0, tyres: 0, brakes: 0 };
    } else if (kind === 'upgrade') {
      if (!p.owned[car] || !UPGRADE_COST[upgrade]) return send(res, 400, { error: 'Unknown upgrade.' });
      const lvl = p.owned[car][upgrade] || 0;
      if (lvl >= 3) return send(res, 400, { error: 'Already maxed.' });
      const cost = UPGRADE_COST[upgrade][lvl];
      if (p.coins < cost) return send(res, 400, { error: 'Not enough coins.' });
      p.coins -= cost;
      p.owned[car][upgrade] = lvl + 1;
    } else return send(res, 400, { error: 'Bad request.' });
    saveJson('accounts.json', accounts);
    return send(res, 200, { profile: p });
  }

  if (route === '/api/reward' && req.method === 'POST') {
    // Coins for finishing a race. Capped per call and per minute.
    const user = userFromReq(req);
    if (!user) return send(res, 401, { error: 'Not signed in.' });
    const { place, racers } = await readBody(req);
    const now = Date.now();
    if (user.lastReward && now - user.lastReward < 30000) return send(res, 429, { error: 'Too soon.' });
    const n = Math.max(1, Math.min(8, Number(racers) || 1));
    const pl = Math.max(1, Math.min(n, Number(place) || n));
    const coins = Math.round(40 + (n > 1 ? (n - pl) / (n - 1) : 0.5) * 110);
    user.lastReward = now;
    user.profile.coins += coins;
    saveJson('accounts.json', accounts);
    return send(res, 200, { coins, profile: user.profile });
  }

  if (route === '/api/times' && req.method === 'GET') {
    const track = url.searchParams.get('track');
    if (!TRACKS.includes(track)) return send(res, 400, { error: 'Unknown track.' });
    return send(res, 200, { track, times: (times[track] || []).slice(0, 20) });
  }

  if (route === '/api/times' && req.method === 'POST') {
    const user = userFromReq(req);
    if (!user) return send(res, 401, { error: 'Sign in to post times.' });
    const { track, time, car } = await readBody(req);
    if (!TRACKS.includes(track)) return send(res, 400, { error: 'Unknown track.' });
    const t = Number(time);
    if (!Number.isFinite(t) || t < MIN_LAP[track] || t > 600) return send(res, 400, { error: 'Time rejected.' });
    const list = times[track] || (times[track] = []);
    const existing = list.find((e) => e.name === user.name);
    let improved = false;
    if (!existing) { list.push({ name: user.name, time: t, car: CAR_IDS.includes(car) ? car : 'rally', date: Date.now() }); improved = true; }
    else if (t < existing.time) { existing.time = t; existing.car = CAR_IDS.includes(car) ? car : existing.car; existing.date = Date.now(); improved = true; }
    list.sort((a, b) => a.time - b.time);
    list.length = Math.min(list.length, 100);
    saveJson('times.json', times);
    const rank = list.findIndex((e) => e.name === user.name) + 1;
    return send(res, 200, { improved, rank, times: list.slice(0, 20) });
  }

  if (route === '/api/health') return send(res, 200, { ok: true, rooms: rooms.size });

  return send(res, 404, { error: 'Not found.' });
}

// ---------------------------------------------------------------- server
const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end(); }
  if (url.pathname.startsWith('/api/')) {
    try { return await api(req, res, url); } catch (e) { console.error(e); return send(res, 500, { error: 'Server error.' }); }
  }
  if (url.pathname.startsWith('/vendor/three/')) {
    const rel = path.normalize(url.pathname.slice('/vendor/three/'.length)).replace(/^(\.\.[/\\])+/, '');
    return serveFile(res, path.join(ROOT, 'node_modules', 'three', rel));
  }
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  serveFile(res, file);
});

// ---------------------------------------------------------------- online rooms
// Each client drives its own car and shares its state. The host's browser also
// drives the room's AI cars. The server relays, keeps the room list and ranks.
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
const rooms = new Map(); // id -> room
let nextClient = 1;

function roomSummary(r) {
  return { id: r.id, name: r.name, track: r.track, laps: r.laps, ai: r.ai, aiLevel: r.aiLevel, players: r.players.length, max: r.max, state: r.state, host: r.players[0]?.name };
}
function roomState(r) {
  return { ...roomSummary(r), players: r.players.map((p) => ({ id: p.id, name: p.name, car: p.car, paint: p.paint, ready: p.ready })), hostId: r.players[0]?.id };
}
function sendTo(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(r, msg, except) { for (const p of r.players) if (p.ws !== except) sendTo(p.ws, msg); }
function lobbyBroadcast() {
  const list = [...rooms.values()].map(roomSummary);
  for (const c of wss.clients) if (!c.room) sendTo(c, { t: 'rooms', rooms: list });
}
function leaveRoom(ws) {
  const r = ws.room;
  if (!r) return;
  r.players = r.players.filter((p) => p.ws !== ws);
  ws.room = null;
  if (!r.players.length) rooms.delete(r.id);
  else {
    broadcast(r, { t: 'left', id: ws.id });
    broadcast(r, { t: 'room', room: roomState(r) });
  }
  lobbyBroadcast();
}
function clean(s, max) { return String(s || '').replace(/[<>]/g, '').slice(0, max).trim(); }

wss.on('connection', (ws, req) => {
  ws.id = nextClient++;
  ws.name = 'Guest' + ws.id;
  ws.msgCount = 0;
  const rateTimer = setInterval(() => { ws.msgCount = 0; }, 1000);
  sendTo(ws, { t: 'hello', id: ws.id, rooms: [...rooms.values()].map(roomSummary) });

  ws.on('message', (buf) => {
    if (++ws.msgCount > 80) return; // flood guard
    let m;
    try { m = JSON.parse(buf); } catch { return; }
    const r = ws.room;
    switch (m.t) {
      case 'auth': {
        const lower = sessions.get(m.token);
        if (lower && accounts[lower]) ws.name = accounts[lower].name;
        else if (m.guest) ws.name = clean(m.guest, 16) || ws.name;
        ws.car = CAR_IDS.includes(m.car) ? m.car : 'rally';
        ws.paint = clean(m.paint, 20) || 'red';
        sendTo(ws, { t: 'me', id: ws.id, name: ws.name });
        break;
      }
      case 'list': sendTo(ws, { t: 'rooms', rooms: [...rooms.values()].map(roomSummary) }); break;
      case 'create': {
        if (r) leaveRoom(ws);
        const id = crypto.randomBytes(3).toString('hex').toUpperCase();
        const room = {
          id, name: clean(m.name, 24) || ws.name + "'s race",
          track: TRACKS.includes(m.track) ? m.track : 'pines',
          laps: Math.max(1, Math.min(5, Number(m.laps) || 3)),
          ai: Math.max(0, Math.min(7, Number(m.ai) || 0)),
          aiLevel: ['easy', 'medium', 'hard'].includes(m.aiLevel) ? m.aiLevel : 'medium',
          max: 8, players: [], state: 'lobby', results: [],
        };
        rooms.set(id, room);
        joinRoom(ws, room);
        break;
      }
      case 'join': {
        const room = rooms.get(String(m.id || '').toUpperCase());
        if (!room) return sendTo(ws, { t: 'error', error: 'Room not found.' });
        if (room.state !== 'lobby') return sendTo(ws, { t: 'error', error: 'That race has already started.' });
        if (room.players.length + room.ai >= room.max && room.ai === 0) return sendTo(ws, { t: 'error', error: 'Room is full.' });
        if (room.players.length >= room.max) return sendTo(ws, { t: 'error', error: 'Room is full.' });
        if (r) leaveRoom(ws);
        joinRoom(ws, room);
        break;
      }
      case 'quick': {
        // Matchmaking: join the fullest open room, otherwise make one.
        const open = [...rooms.values()].filter((x) => x.state === 'lobby' && x.players.length < x.max).sort((a, b) => b.players.length - a.players.length);
        if (open.length) joinRoom(ws, open[0]);
        else {
          const id = crypto.randomBytes(3).toString('hex').toUpperCase();
          const room = { id, name: 'Quick race', track: TRACKS[Math.floor(Math.random() * TRACKS.length)], laps: 3, ai: 3, aiLevel: 'medium', max: 8, players: [], state: 'lobby', results: [] };
          rooms.set(id, room);
          joinRoom(ws, room);
        }
        break;
      }
      case 'leave': leaveRoom(ws); break;
      case 'settings': {
        if (!r || r.players[0]?.ws !== ws || r.state !== 'lobby') break;
        if (TRACKS.includes(m.track)) r.track = m.track;
        if (m.laps) r.laps = Math.max(1, Math.min(5, Number(m.laps)));
        if (m.ai !== undefined) r.ai = Math.max(0, Math.min(r.max - r.players.length, Number(m.ai) || 0));
        if (['easy', 'medium', 'hard'].includes(m.aiLevel)) r.aiLevel = m.aiLevel;
        broadcast(r, { t: 'room', room: roomState(r) });
        lobbyBroadcast();
        break;
      }
      case 'car': {
        ws.car = CAR_IDS.includes(m.car) ? m.car : ws.car;
        ws.paint = clean(m.paint, 20) || ws.paint;
        if (r) {
          const p = r.players.find((x) => x.ws === ws);
          if (p) { p.car = ws.car; p.paint = ws.paint; }
          broadcast(r, { t: 'room', room: roomState(r) });
        }
        break;
      }
      case 'ready': {
        if (!r) break;
        const p = r.players.find((x) => x.ws === ws);
        if (p) p.ready = !!m.ready;
        broadcast(r, { t: 'room', room: roomState(r) });
        break;
      }
      case 'chat': {
        const text = clean(m.text, 200);
        if (!text) break;
        const msg = { t: 'chat', from: ws.name, text };
        if (r) broadcast(r, msg);
        else for (const c of wss.clients) if (!c.room) sendTo(c, msg);
        break;
      }
      case 'start': {
        if (!r || r.players[0]?.ws !== ws || r.state !== 'lobby') break;
        r.state = 'racing';
        r.results = [];
        r.startAt = Date.now() + 4000;
        const grid = r.players.map((p, i) => ({ id: p.id, slot: i }));
        broadcast(r, { t: 'start', startAt: r.startAt, serverNow: Date.now(), grid, room: roomState(r) });
        lobbyBroadcast();
        break;
      }
      case 's': // car state, relayed as-is with the sender id
        if (r && r.state === 'racing') broadcast(r, { t: 's', id: ws.id, d: m.d }, ws);
        break;
      case 'ai': // host-driven AI states
        if (r && r.state === 'racing' && r.players[0]?.ws === ws) broadcast(r, { t: 'ai', d: m.d }, ws);
        break;
      case 'fx': // item hits, broken obstacles, item boxes
        if (r && r.state === 'racing') broadcast(r, { t: 'fx', id: ws.id, d: m.d }, ws);
        break;
      case 'finish': {
        if (!r || r.state !== 'racing') break;
        const who = m.ai !== undefined && r.players[0]?.ws === ws ? 'ai' + Number(m.ai) : 'p' + ws.id;
        if (r.results.find((x) => x.key === who)) break;
        const name = who.startsWith('ai') ? clean(m.name, 20) : ws.name;
        r.results.push({ key: who, name, time: Number(m.time) || 0 });
        broadcast(r, { t: 'results', results: r.results });
        const humansDone = r.players.every((p) => r.results.find((x) => x.key === 'p' + p.id));
        if (humansDone) {
          r.state = 'lobby';
          for (const p of r.players) p.ready = false;
          setTimeout(() => { broadcast(r, { t: 'room', room: roomState(r) }); lobbyBroadcast(); }, 100);
        }
        break;
      }
      case 'ping': sendTo(ws, { t: 'pong', c: m.c, s: Date.now() }); break;
    }
  });

  ws.on('close', () => { clearInterval(rateTimer); leaveRoom(ws); });
});

function joinRoom(ws, room) {
  ws.room = room;
  room.players.push({ ws, id: ws.id, name: ws.name, car: ws.car || 'rally', paint: ws.paint || 'red', ready: false });
  if (room.players.length + room.ai > room.max) room.ai = room.max - room.players.length;
  sendTo(ws, { t: 'joined', room: roomState(room) });
  broadcast(room, { t: 'room', room: roomState(room) });
  broadcast(room, { t: 'chat', from: '•', text: `${ws.name} joined` });
  lobbyBroadcast();
}

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Pine Rush running at http://localhost:${PORT}`);
    const nets = require('os').networkInterfaces();
    for (const list of Object.values(nets)) for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal) console.log(`  On your Wi-Fi: http://${n.address}:${PORT}`);
    }
  });
}

module.exports = { server };
