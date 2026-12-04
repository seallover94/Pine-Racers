// Pine Rush game server: serves the website, the account API and the
// real-time multiplayer connection.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Accounts } from './accounts.js';
import { Lobby } from './rooms.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');

const accounts = new Accounts(DATA_DIR);
const lobby = new Lobby(accounts);

// Folders the browser may read from
const STATIC = [
  { prefix: '/shared/', dir: path.join(ROOT, 'shared') },
  { prefix: '/vendor/three/', dir: path.join(ROOT, 'node_modules', 'three', 'build') },
  { prefix: '/vendor/three-addons/', dir: path.join(ROOT, 'node_modules', 'three', 'examples', 'jsm') },
  { prefix: '/', dir: path.join(ROOT, 'public') },
];

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.glb': 'model/gltf-binary', '.obj': 'text/plain', '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(req, res) {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  for (const s of STATIC) {
    if (!url.startsWith(s.prefix)) continue;
    let rel = url.slice(s.prefix.length) || 'index.html';
    const file = path.resolve(s.dir, rel);
    if (!file.startsWith(s.dir)) break; // no escaping the folder
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': s.prefix === '/vendor/three/' ? 'public, max-age=86400' : 'no-cache',
      });
      fs.createReadStream(file).pipe(res);
    });
    return;
  }
  res.writeHead(404); res.end('Not found');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 10000) { reject(new Error('Too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { reject(new Error('Bad JSON')); } });
    req.on('error', reject);
  });
}

function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function tokenOf(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

async function api(req, res, route) {
  const ip = req.socket.remoteAddress || '';
  try {
    if (req.method === 'POST' && route === 'register') {
      const b = await readBody(req);
      json(res, 200, await accounts.register(b.username, b.password));
    } else if (req.method === 'POST' && route === 'login') {
      const b = await readBody(req);
      json(res, 200, await accounts.login(b.username, b.password, ip));
    } else if (req.method === 'POST' && route === 'logout') {
      accounts.logout(tokenOf(req));
      json(res, 200, { ok: true });
    } else if (req.method === 'GET' && route === 'me') {
      const key = accounts.check(tokenOf(req));
      if (!key) return json(res, 401, { error: 'Please sign in again.' });
      json(res, 200, { profile: accounts.profile(key) });
    } else if (req.method === 'POST' && route === 'timetrial') {
      const key = accounts.check(tokenOf(req));
      if (!key) return json(res, 401, { error: 'Please sign in again.' });
      const b = await readBody(req);
      const improved = accounts.recordTimeTrial(key, String(b.track || 'pines'), b.bestLap, b.total);
      json(res, 200, { improved, profile: accounts.profile(key) });
    } else if (req.method === 'POST' && route === 'reward') {
      const key = accounts.check(tokenOf(req));
      if (!key) return json(res, 401, { error: 'Please sign in again.' });
      const b = await readBody(req);
      const coins = accounts.rewardOffline(key, b.place, b.field, b.laps);
      json(res, 200, { coins, profile: accounts.profile(key) });
    } else if (req.method === 'POST' && route === 'daily-claim') {
      const key = accounts.check(tokenOf(req));
      if (!key) return json(res, 401, { error: 'Please sign in again.' });
      const b = await readBody(req);
      const coins = accounts.claimDaily(key, String(b.id || ''), b.stats);
      json(res, 200, { coins, profile: accounts.profile(key) });
    } else if (req.method === 'POST' && route === 'tutorial-done') {
      const key = accounts.check(tokenOf(req));
      if (!key) return json(res, 401, { error: 'Please sign in again.' });
      const coins = accounts.tutorialDone(key);
      json(res, 200, { coins, profile: accounts.profile(key) });
    } else if (req.method === 'POST' && route === 'upgrade') {
      const key = accounts.check(tokenOf(req));
      if (!key) return json(res, 401, { error: 'Please sign in again.' });
      const b = await readBody(req);
      accounts.buyUpgrade(key, String(b.car || ''), String(b.part || ''));
      json(res, 200, { profile: accounts.profile(key) });
    } else if (req.method === 'POST' && route === 'cup-finish') {
      const key = accounts.check(tokenOf(req));
      if (!key) return json(res, 401, { error: 'Please sign in again.' });
      const b = await readBody(req);
      const coins = accounts.cupFinish(key, String(b.cup || ''), b.place);
      json(res, 200, { coins, profile: accounts.profile(key) });
    } else if (req.method === 'POST' && route === 'buy-car') {
      const key = accounts.check(tokenOf(req));
      if (!key) return json(res, 401, { error: 'Please sign in again.' });
      const b = await readBody(req);
      accounts.buyCar(key, String(b.car || ''));
      json(res, 200, { profile: accounts.profile(key) });
    } else if (req.method === 'GET' && route === 'ranked-leaderboard') {
      json(res, 200, { list: accounts.rankedLeaderboard(20) });
    } else if (req.method === 'GET' && route === 'leaderboard') {
      const trackId = new URL(req.url, 'http://x').searchParams.get('track') || 'pines';
      json(res, 200, { list: accounts.leaderboard(trackId, 10) });
    } else {
      json(res, 404, { error: 'Unknown request' });
    }
  } catch (e) {
    json(res, 400, { error: e.message || 'Something went wrong' });
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) api(req, res, url.pathname.slice(5));
  else serveStatic(req, res);
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
wss.on('connection', (ws, req) => {
  const client = lobby.connect(ws, req.socket.remoteAddress);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    try { lobby.handle(client, msg); } catch (e) { console.error('Message error:', e); }
  });
  ws.on('close', () => lobby.disconnect(client));
  ws.on('error', () => {});
});

// Drop connections that stopped answering
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 15000);

server.listen(PORT, () => {
  console.log(`\n  Pine Rush is running!\n`);
  console.log(`  On this computer:   http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`  On your Wi-Fi:      http://${a.address}:${PORT}`);
    }
  }
  console.log('\n  Press Ctrl+C to stop.\n');
});

function shutdown() {
  accounts.flush();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
