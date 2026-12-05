// Storage: a SQLite database (Node's built-in node:sqlite, no extra packages).
// Every write is a real database transaction, so a crash or power cut can't
// leave the save half written. A copy of the database is kept every day.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const BACKUP_DAYS = 7;

// Picks where accounts are kept: Firestore when STORE=firestore (for Cloud
// Run, whose disk is wiped), otherwise this SQLite file.
export async function openStore(dir) {
  if (String(process.env.STORE || '').toLowerCase() === 'firestore') {
    const { FirestoreStore } = await import('./firestore.js');
    return FirestoreStore.open();
  }
  return new Store(dir);
}

export class Store {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.dir = dir;
    this.file = path.join(dir, 'pine-rush.db');
    this.db = new DatabaseSync(this.file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS users (
        key TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (
        hash TEXT PRIMARY KEY, user TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user);
      CREATE TABLE IF NOT EXISTS bans (
        key TEXT PRIMARY KEY, reason TEXT, until INTEGER, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, reporter TEXT NOT NULL,
        target TEXT NOT NULL, reason TEXT, context TEXT, done INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, user TEXT, info TEXT);
    `);
    this.q = {
      allUsers: this.db.prepare('SELECT key, data FROM users'),
      putUser: this.db.prepare('INSERT INTO users (key, data, updated) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data, updated = excluded.updated'),
      delUser: this.db.prepare('DELETE FROM users WHERE key = ?'),
      allSessions: this.db.prepare('SELECT hash, user, expires FROM sessions'),
      putSession: this.db.prepare('INSERT OR REPLACE INTO sessions (hash, user, expires) VALUES (?, ?, ?)'),
      delSession: this.db.prepare('DELETE FROM sessions WHERE hash = ?'),
      delUserSessions: this.db.prepare('DELETE FROM sessions WHERE user = ?'),
      dropExpired: this.db.prepare('DELETE FROM sessions WHERE expires < ?'),
      getBan: this.db.prepare('SELECT key, reason, until, at FROM bans WHERE key = ?'),
      putBan: this.db.prepare('INSERT OR REPLACE INTO bans (key, reason, until, at) VALUES (?, ?, ?, ?)'),
      delBan: this.db.prepare('DELETE FROM bans WHERE key = ?'),
      allBans: this.db.prepare('SELECT key, reason, until, at FROM bans ORDER BY at DESC'),
      addReport: this.db.prepare('INSERT INTO reports (at, reporter, target, reason, context) VALUES (?, ?, ?, ?, ?)'),
      openReports: this.db.prepare('SELECT id, at, reporter, target, reason, context FROM reports WHERE done = 0 ORDER BY id'),
      closeReport: this.db.prepare('UPDATE reports SET done = 1 WHERE id = ?'),
      audit: this.db.prepare('INSERT INTO audit (at, kind, user, info) VALUES (?, ?, ?, ?)'),
      recentAudit: this.db.prepare('SELECT at, kind, user, info FROM audit ORDER BY id DESC LIMIT ?'),
    };
  }

  // ---- users (kept in memory by Accounts, written here when they change) ----
  loadUsers() {
    const out = Object.create(null);
    for (const row of this.q.allUsers.all()) {
      try { out[row.key] = JSON.parse(row.data); } catch { /* skip a damaged row */ }
    }
    return out;
  }

  // write several users in one transaction: all of them land, or none do
  saveUsers(entries) {
    if (!entries.length) return;
    const now = Date.now();
    this.db.exec('BEGIN');
    try {
      for (const [key, json] of entries) this.q.putUser.run(key, json, now);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  deleteUser(key) { this.q.delUser.run(key); this.q.delUserSessions.run(key); }
  getUser(key) {
    const row = this.db.prepare('SELECT data FROM users WHERE key = ?').get(key);
    return row ? JSON.parse(row.data) : null;
  }

  // ---- sessions ----
  loadSessions() {
    this.q.dropExpired.run(Date.now());
    const out = Object.create(null);
    for (const s of this.q.allSessions.all()) out[s.hash] = { user: s.user, expires: s.expires };
    return out;
  }
  putSession(hash, user, expires) { this.q.putSession.run(hash, user, expires); }
  deleteSession(hash) { this.q.delSession.run(hash); }
  deleteUserSessions(key) { this.q.delUserSessions.run(key); }

  // ---- bans ----
  getBan(key) {
    const b = this.q.getBan.get(key);
    if (!b) return null;
    if (b.until && b.until < Date.now()) { this.q.delBan.run(key); return null; }
    return b;
  }
  ban(key, reason, until = null) { this.q.putBan.run(key, String(reason || ''), until, Date.now()); }
  unban(key) { this.q.delBan.run(key); }
  bans() { return this.q.allBans.all(); }

  // ---- reports and the audit log ----
  report(reporter, target, reason, context) { this.q.addReport.run(Date.now(), reporter, target, String(reason || '').slice(0, 300), String(context || '').slice(0, 4000)); }
  openReports() { return this.q.openReports.all(); }
  closeReport(id) { this.q.closeReport.run(id); }
  audit(kind, user, info) { try { this.q.audit.run(Date.now(), kind, user || null, info ? JSON.stringify(info).slice(0, 2000) : null); } catch { /* never let logging break the game */ } }
  recentAudit(n = 50) { return this.q.recentAudit.all(n); }

  // ---- old saves: move users.json / sessions.json into the database once ----
  migrateJson() {
    const usersFile = path.join(this.dir, 'users.json');
    if (!fs.existsSync(usersFile)) return 0;
    const users = readJson(usersFile, {});
    const sessions = readJson(path.join(this.dir, 'sessions.json'), {});
    const entries = Object.entries(users).filter(([k]) => /^[a-z0-9_]{3,16}$/.test(k)).map(([k, u]) => [k, JSON.stringify(u)]);
    this.saveUsers(entries);
    for (const [hash, s] of Object.entries(sessions)) if (s && s.user && s.expires > Date.now()) this.putSession(hash, s.user, s.expires);
    // keep the old files, renamed, in case anything needs checking later
    fs.renameSync(usersFile, usersFile + '.migrated');
    const sf = path.join(this.dir, 'sessions.json');
    if (fs.existsSync(sf)) fs.renameSync(sf, sf + '.migrated');
    return entries.length;
  }

  // ---- a copy of the database every day, the last week kept ----
  backup() {
    const dir = path.join(this.dir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const name = `pine-rush-${new Date().toISOString().slice(0, 10)}.db`;
    const dest = path.join(dir, name);
    if (fs.existsSync(dest)) return null;
    this.db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    const old = fs.readdirSync(dir).filter((f) => /^pine-rush-\d{4}-\d\d-\d\d\.db$/.test(f)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - BACKUP_DAYS))) fs.rmSync(path.join(dir, f));
    return dest;
  }

  close() { try { this.db.close(); } catch { /* already closed */ } }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
