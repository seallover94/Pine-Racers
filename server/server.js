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
import zlib from 'node:zlib';
import { UserError, Limiter, clientIp, securityHeaders, inlineScriptHash, originOk } from './security.js';
import { openStore } from './db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');

// Accounts live in SQLite (data/) or, with STORE=firestore, in Google Firestore
const accounts = new Accounts(await openStore(DATA_DIR));
const lobby = new Lobby(accounts);

// The CSP allows the page's one inline script (its import map) by hash
const IMPORT_MAP_HASH = inlineScriptHash(fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8'));

// Folders the browser may read from
const STATIC = [
  { prefix: '/shared/', dir: path.join(ROOT, 'shared') },
  { prefix: '/vendor/three/', dir: path.join(ROOT, 'node_modules', 'three', 'build') },
  { prefix: '/vendor/three-addons/', dir: path.join(ROOT, 'node_modules', 'three', 'examples', 'jsm') },
  { prefix: '/', dir: path.join(ROOT, 'public') },
];

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.glb': 'model/gltf-binary', '.obj': 'text/plain', '.txt': 'text/plain; charset=utf-8',
};

// ---------------------------------------------------------------- limits
const reqLimit = new Limiter(300, 60, 120);        // any request: 300 a minute per address
const apiLimit = new Limiter(90, 60, 60);          // API calls: 90 a minute per address (bursts of 60)
const signupLimit = new Limiter(5, 3600, 5);       // new accounts: 5 an hour per address
const loginLimit = new Limiter(20, 600, 10);       // sign-in attempts: 20 per 10 minutes per address
const wsPerIp = new Map();                         // open game connections per address
const MAX_WS_PER_IP = 6;
const MAX_WS_TOTAL = 2000;

// ---------------------------------------------------------------- compression
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.obj', '.txt']);
const zipped = new Map(); // file|etag|encoding -> compressed bytes (made once, reused)
function pickEncoding(accept = '') {
  if (/\bbr\b/.test(accept)) return 'br';
  if (/\bgzip\b/.test(accept)) return 'gzip';
  return null;
}
function compressed(file, etag, enc, done) {
  const key = `${file}|${etag}|${enc}`;
  if (zipped.has(key)) { done(null, zipped.get(key)); return; }
  fs.readFile(file, (err, data) => {
    if (err) { done(err); return; }
    const finish = (zErr, buf) => {
      if (zErr) { done(zErr); return; }
      zipped.set(key, buf);
      done(null, buf);
    };
    if (enc === 'br') zlib.brotliCompress(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } }, finish);
    else zlib.gzip(data, { level: 9 }, finish);
  });
}

function serveStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return; }
  let url;
  try { url = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); res.end('Bad request'); return; }
  if (url.includes('\0') || /(^|\/)\.[^/]/.test(url)) { res.writeHead(404); res.end('Not found'); return; } // no hidden files
  for (const s of STATIC) {
    if (!url.startsWith(s.prefix)) continue;
    const rel = url.slice(s.prefix.length) || 'index.html';
    const file = path.resolve(s.dir, rel);
    if (file !== s.dir && !file.startsWith(s.dir + path.sep)) break; // no escaping the folder
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); res.end('Not found'); return; }
      const ext = path.extname(file);
      // Bandwidth costs money on a host, so: big files (models, music, the 3D
      // engine) are cached by the browser for a week, everything else is
      // re-checked but only sent again when it changed (ETag), and text files
      // are sent compressed.
      const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
      const longCache = url.startsWith('/assets/') || url.startsWith('/vendor/');
      const headers = {
        'Content-Type': TYPES[ext] || 'application/octet-stream',
        'Cache-Control': longCache ? 'public, max-age=604800' : 'no-cache',
        ETag: etag,
        Vary: 'Accept-Encoding',
      };
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
      const enc = COMPRESSIBLE.has(ext) ? pickEncoding(req.headers['accept-encoding']) : null;
      if (enc) {
        compressed(file, etag, enc, (cErr, buf) => {
          if (cErr) { res.writeHead(500); res.end(); return; }
          res.writeHead(200, { ...headers, 'Content-Encoding': enc, 'Content-Length': buf.length });
          res.end(req.method === 'HEAD' ? undefined : buf);
        });
        return;
      }
      res.writeHead(200, { ...headers, 'Content-Length': st.size });
      if (req.method === 'HEAD') { res.end(); return; }
      const stream = fs.createReadStream(file);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    });
    return;
  }
  res.writeHead(404); res.end('Not found');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) { req.resume(); reject(new UserError('Bad request')); return; }
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 10000) { reject(new UserError('Too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString() || '{}');
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
      } catch { reject(new UserError('Bad request')); }
    });
    req.on('error', reject);
  });
}

function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function tokenOf(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7, 200) : null;
}

// routes that need you signed in: (key, body, req) -> reply
const AUTHED = {
  'POST timetrial': (key, b) => { const improved = accounts.recordTimeTrial(key, b.ticket, b.bestLap, b.total); return { improved, profile: accounts.profile(key) }; },
  'POST race-start': (key, b) => ({ ticket: accounts.startRace(key, b) }),
  'POST reward': (key, b) => { const coins = accounts.rewardOffline(key, b.ticket, b.place); return { coins, profile: accounts.profile(key) }; },
  'POST daily-claim': (key, b) => { const coins = accounts.claimDaily(key, String(b.id || ''), b.stats); return { coins, profile: accounts.profile(key) }; },
  'POST tutorial-done': (key) => { const coins = accounts.tutorialDone(key); return { coins, profile: accounts.profile(key) }; },
  'POST upgrade': (key, b) => { accounts.buyUpgrade(key, String(b.car || ''), String(b.part || '')); return { profile: accounts.profile(key) }; },
  'POST cup-finish': (key, b) => { const coins = accounts.cupFinish(key, String(b.cup || ''), b.place); return { coins, profile: accounts.profile(key) }; },
  'POST buy-car': (key, b) => { accounts.buyCar(key, String(b.car || '')); return { profile: accounts.profile(key) }; },
  'GET me': async (key) => { await accounts.refreshUser(key); return { profile: accounts.profile(key) }; },
};

async function api(req, res, route) {
  // health check for hosts (Cloud Run, Render...): is the server up?
  // Answered before the rate limits so frequent checks never get refused.
  if (req.method === 'GET' && route === 'health') return json(res, 200, { ok: true, uptime: Math.round(process.uptime()) });
  const ip = clientIp(req);
  if (!apiLimit.take(ip)) return json(res, 429, { error: 'Slow down a little and try again.' });
  try {
    const name = req.method + ' ' + route;
    if (name === 'POST register') {
      // only accounts actually made count towards the hourly limit (a typo in a password shouldn't)
      if (!signupLimit.can(ip)) return json(res, 429, { error: 'Too many new accounts from your connection. Try again later.' });
      const b = await readBody(req);
      const out = await accounts.register(b.username, b.password, ip);
      signupLimit.take(ip);
      return json(res, 200, out);
    }
    if (name === 'POST login') {
      if (!loginLimit.take(ip)) return json(res, 429, { error: 'Too many tries. Wait a few minutes.' });
      const b = await readBody(req);
      return json(res, 200, await accounts.login(b.username, b.password, ip));
    }
    if (name === 'POST logout') { accounts.logout(tokenOf(req)); return json(res, 200, { ok: true }); }
    if (name === 'GET ranked-leaderboard') return json(res, 200, { list: accounts.rankedLeaderboard(20) });
    if (name === 'GET leaderboard') {
      const trackId = new URL(req.url, 'http://x').searchParams.get('track') || 'pines';
      return json(res, 200, { list: accounts.leaderboard(trackId, 10) });
    }
    const handler = AUTHED[name];
    if (!handler) return json(res, 404, { error: 'Unknown request' });
    const key = accounts.check(tokenOf(req));
    if (!key) return json(res, 401, { error: 'Please sign in again.' });
    const b = req.method === 'POST' ? await readBody(req) : {};
    return json(res, 200, await handler(key, b, req));
  } catch (e) {
    if (e instanceof UserError) return json(res, 400, { error: e.message });
    console.error('API error:', route, e);
    return json(res, 500, { error: 'Something went wrong' });
  }
}

const server = http.createServer((req, res) => {
  try {
    securityHeaders(req, res, IMPORT_MAP_HASH);
    if (!reqLimit.take(clientIp(req))) { res.writeHead(429); res.end('Too many requests'); return; }
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) api(req, res, url.pathname.slice(5));
    else serveStatic(req, res);
  } catch (e) {
    console.error('Request error:', e);
    if (!res.headersSent) { res.writeHead(400); res.end('Bad request'); }
  }
});
server.requestTimeout = 20000;
server.headersTimeout = 15000;
server.maxHeadersCount = 50;

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024, perMessageDeflate: false });
wss.on('connection', (ws, req) => {
  const ip = clientIp(req);
  const open = wsPerIp.get(ip) || 0;
  if (!originOk(req) || open >= MAX_WS_PER_IP || wss.clients.size > MAX_WS_TOTAL) { ws.close(1008, 'Not allowed'); return; }
  wsPerIp.set(ip, open + 1);
  const client = lobby.connect(ws, ip);
  // 60 messages a second is plenty (the game sends about 20); more is a flood
  const msgLimit = new Limiter(60, 1, 120);
  let floods = 0;
  ws.isAlive = true;
  // connections that don't sign in quickly are closed
  const authTimer = setTimeout(() => { if (!client.user) ws.close(1008, 'Sign in first'); }, 15000);
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    if (!msgLimit.take('m')) { if (++floods > 200) ws.close(1008, 'Too many messages'); return; }
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    try { lobby.handle(client, msg); } catch (e) { console.error('Message error:', e); }
  });
  ws.on('close', () => {
    clearTimeout(authTimer);
    const n = (wsPerIp.get(ip) || 1) - 1;
    if (n > 0) wsPerIp.set(ip, n); else wsPerIp.delete(ip);
    lobby.disconnect(client);
  });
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

// Kick anyone who was banned while playing
setInterval(() => lobby.kickBanned(), 15000).unref();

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

// A bug in one request should never take the whole game down
process.on('uncaughtException', (e) => console.error('Unexpected error (kept running):', e));
process.on('unhandledRejection', (e) => console.error('Unexpected rejection (kept running):', e));

// Cloud Run gives a server 10 seconds after asking it to stop: save
// everything that's still waiting, then exit.
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  const timeout = new Promise((r) => setTimeout(r, 8000));
  try { await Promise.race([Promise.resolve(accounts.close()), timeout]); } catch (e) { console.error('Saving on shutdown failed:', e.message); }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
