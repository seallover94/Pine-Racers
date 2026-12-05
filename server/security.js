// Security helpers for the server: who is asking (their real address, even
// behind a host's proxy), rate limits, safe response headers, and errors that
// are safe to show to players.
import crypto from 'node:crypto';

// An error whose message is meant for the player ("Wrong password"). Any
// other error is shown as "Something went wrong" so nothing internal leaks.
export class UserError extends Error {}
export const fail = (msg) => { throw new UserError(msg); };

// Behind a hosting service every request comes from the host's proxy, so the
// real address is in X-Forwarded-For. Only trust that header when told to
// (TRUST_PROXY=1), because anyone can send it. The proxy adds the real address
// at the end, so read from the right.
const TRUST_PROXY = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';
export function clientIp(req) {
  if (TRUST_PROXY) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
}
export const isHttps = (req) => (TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');

// Token bucket rate limiter: `rate` actions per `perSec` seconds, bursts up to `burst`.
export class Limiter {
  constructor(rate, perSec, burst = rate) {
    this.rate = rate / perSec; this.burst = burst; this.b = new Map();
    setInterval(() => { const now = Date.now(); for (const [k, v] of this.b) if (now - v.t > 600000) this.b.delete(k); }, 60000).unref();
  }
  // would take() succeed right now? (without using anything up)
  can(key, n = 1) {
    const v = this.b.get(key);
    if (!v) return true;
    return Math.min(this.burst, v.tokens + ((Date.now() - v.t) / 1000) * this.rate) >= n;
  }
  take(key, n = 1) {
    const now = Date.now();
    let v = this.b.get(key);
    if (!v) { v = { tokens: this.burst, t: now }; this.b.set(key, v); }
    v.tokens = Math.min(this.burst, v.tokens + ((now - v.t) / 1000) * this.rate);
    v.t = now;
    if (v.tokens < n) return false;
    v.tokens -= n;
    return true;
  }
}

// Password hashing is deliberately slow; never run too many at once, so a
// flood of sign-in attempts can't freeze the server.
let running = 0;
const waiting = [];
export async function withHashSlot(fn) {
  if (running >= 4) {
    if (waiting.length >= 60) fail('The server is busy. Try again in a moment.');
    await new Promise((r) => waiting.push(r));
  }
  running++;
  try { return await fn(); } finally {
    running--;
    const next = waiting.shift();
    if (next) next();
  }
}

// Passwords nobody should use
const COMMON = new Set(['password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwertyui', 'qwerty123', '11111111', '00000000', 'iloveyou', 'abcdefgh', 'abc12345', 'letmein1', 'football', 'baseball', 'welcome1', 'pinerush', 'pinerush1', 'princess', 'sunshine', 'superman', 'trustno1', 'passw0rd', 'minecraft', 'fortnite']);
export function passwordProblem(pw, username) {
  if (pw.length < 8) return 'Password must be at least 8 characters';
  if (pw.length > 100) return 'Password is too long';
  if (COMMON.has(pw.toLowerCase())) return 'That password is too easy to guess';
  if (username && pw.toLowerCase().includes(username.toLowerCase())) return "Your password can't contain your username";
  if (/^(.)\1+$/.test(pw)) return 'That password is too easy to guess';
  return null;
}

// Safe headers for every response. The page may only run its own scripts
// (plus its one inline import map, allowed by its exact hash), load fonts
// from Google Fonts, and talk to this same server.
export function securityHeaders(req, res, importMapHash) {
  const host = String(req.headers.host || '').replace(/[^a-zA-Z0-9.:[\]-]/g, '');
  const ws = host ? ` ws://${host} wss://${host}` : '';
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    `script-src 'self'${importMapHash ? ` '${importMapHash}'` : ''}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    `connect-src 'self'${ws}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

// CSP hash of the page's inline import map
export function inlineScriptHash(html) {
  const m = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  return m ? 'sha256-' + crypto.createHash('sha256').update(m[1].replace(/\r\n?/g, '\n')).digest('base64') : null;
}

// Does a WebSocket's Origin match the site? (Stops other websites from
// opening a connection from a player's browser.) No Origin = not a browser.
export function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
