// Storage in Google Firestore, for hosting on Cloud Run (whose own disk is
// wiped whenever it scales to zero). Same methods as the SQLite Store in
// db.js. Talks to Firestore's REST API with plain fetch: no extra packages,
// and on Cloud Run no keys either (the server signs in through Google's
// metadata server).
//
// Everything is kept in memory and changes are written in batches about once
// a second, so the free tier (50k reads / 20k writes a day) goes a long way.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const META = 'http://metadata.google.internal/computeMetadata/v1';
const AUDIT_PER_HOUR = 200; // security log entries kept per hour (the rest are dropped, to save writes)

// Firestore stores typed values: turn them into plain JS and back
function enc(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  return { stringValue: String(v) };
}
function dec(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  return null;
}
const fieldsOf = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, enc(v)]));
const plain = (doc) => Object.fromEntries(Object.entries(doc.fields || {}).map(([k, v]) => [k, dec(v)]));
const idOf = (doc) => doc.name.slice(doc.name.lastIndexOf('/') + 1);
const randomId = () => crypto.randomBytes(12).toString('hex');

export class FirestoreStore {
  // opts: { project, database, emulator (host:port, for tests), fetch }
  static async open(opts = {}) {
    const s = new FirestoreStore(opts);
    await s.init();
    return s;
  }

  constructor({ project, database = '(default)', emulator = process.env.FIRESTORE_EMULATOR_HOST, fetch: fetchImpl = fetch } = {}) {
    this.project = project || process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || '';
    this.database = database;
    this.emulator = emulator || null;
    this.fetch = fetchImpl;
    this.users = Object.create(null);
    this.sessions = Object.create(null);
    this.banList = Object.create(null);
    this.queue = new Map();      // document name -> pending write (the newest wins)
    this.flushing = null;
    this.token = null;
    this.auditCount = { hour: 0, n: 0 };
  }

  get root() { return `projects/${this.project}/databases/${this.database}/documents`; }
  get api() { return `${this.emulator ? `http://${this.emulator}` : 'https://firestore.googleapis.com'}/v1/${this.root}`; }
  name(coll, id) { return `${this.root}/${coll}/${id}`; }

  // ---- signing in to Google ----
  async accessToken() {
    if (this.emulator) return 'owner';
    if (this.token && this.token.until > Date.now()) return this.token.value;
    let value = process.env.FIRESTORE_TOKEN || null, life = 3000;
    if (!value) {
      try { // on Cloud Run (and any Google Cloud machine)
        const r = await this.fetch(`${META}/instance/service-accounts/default/token`, { headers: { 'Metadata-Flavor': 'Google' } });
        if (r.ok) { const j = await r.json(); value = j.access_token; life = j.expires_in || 3000; }
      } catch { /* not on Google Cloud */ }
    }
    if (!value) {
      try { value = execFileSync('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* no gcloud */ }
    }
    if (!value) throw new Error('No Google sign-in found for Firestore. Run this on Cloud Run, or sign in with gcloud.');
    this.token = { value, until: Date.now() + (life - 60) * 1000 };
    return value;
  }

  async findProject() {
    if (this.project) return;
    try {
      const r = await this.fetch(`${META}/project/project-id`, { headers: { 'Metadata-Flavor': 'Google' } });
      if (r.ok) this.project = (await r.text()).trim();
    } catch { /* not on Google Cloud */ }
    if (!this.project) throw new Error('Set GOOGLE_CLOUD_PROJECT to your Google Cloud project id.');
  }

  async req(method, url, body) {
    const r = await this.fetch(url, {
      method,
      headers: { Authorization: `Bearer ${await this.accessToken()}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) throw new Error(`Firestore ${method} failed: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.status === 204 ? {} : r.json();
  }

  async list(coll) {
    const out = [];
    let page = '';
    do {
      const j = await this.req('GET', `${this.api}/${coll}?pageSize=300${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
      out.push(...(j.documents || []));
      page = j.nextPageToken || '';
    } while (page);
    return out;
  }

  async query(coll, field, op, value, orderBy = null, limit = 0) {
    const sq = { from: [{ collectionId: coll }] };
    if (field) sq.where = { fieldFilter: { field: { fieldPath: field }, op, value: enc(value) } };
    if (orderBy) sq.orderBy = [{ field: { fieldPath: orderBy }, direction: 'DESCENDING' }];
    if (limit) sq.limit = limit;
    const rows = await this.req('POST', `${this.api}:runQuery`, { structuredQuery: sq });
    return rows.filter((r) => r.document).map((r) => r.document);
  }

  // ---- start: load everything the game needs into memory ----
  async init() {
    await this.findProject();
    for (const d of await this.list('users')) {
      try { this.users[idOf(d)] = JSON.parse(plain(d).data); } catch { /* skip a damaged account */ }
    }
    const now = Date.now();
    for (const d of await this.list('sessions')) {
      const s = plain(d);
      if (s.expires > now) this.sessions[idOf(d)] = { user: s.user, expires: s.expires };
      else this.write({ delete: d.name });
    }
    await this.refreshBans();
    // bans made with the moderator commands reach the game within a minute
    this.banTimer = setInterval(() => this.refreshBans().catch(() => {}), 60000);
    this.banTimer.unref();
    this.flushTimer = setInterval(() => this.flush().catch(() => {}), 1000);
    this.flushTimer.unref();
  }

  async refreshBans() {
    const fresh = Object.create(null);
    for (const d of await this.list('bans')) fresh[idOf(d)] = { key: idOf(d), ...plain(d) };
    this.banList = fresh;
  }

  // ---- writing: queued, the newest change to a document wins, sent in batches ----
  write(w) {
    const name = w.update ? w.update.name : w.delete;
    this.queue.set(name, w);
  }
  put(coll, id, data) { this.write({ update: { name: this.name(coll, id), fields: fieldsOf(data) } }); }
  del(coll, id) { this.write({ delete: this.name(coll, id) }); }

  async flush() {
    if (this.flushing) return this.flushing;
    if (!this.queue.size) return;
    this.flushing = (async () => {
      while (this.queue.size) {
        const batch = [...this.queue.entries()].slice(0, 400);
        for (const [name] of batch) this.queue.delete(name);
        try {
          await this.req('POST', `${this.api}:commit`, { writes: batch.map(([, w]) => w) });
        } catch (e) {
          // put them back (unless something newer arrived) and try again next time
          for (const [name, w] of batch) if (!this.queue.has(name)) this.queue.set(name, w);
          console.error('Saving to Firestore failed (will retry):', e.message);
          break;
        }
      }
    })().finally(() => { this.flushing = null; });
    return this.flushing;
  }

  // ---- the same methods as the SQLite Store ----
  loadUsers() { return this.users; }
  saveUsers(entries) {
    const now = Date.now();
    for (const [key, json] of entries) this.put('users', key, { data: json, updated: now });
  }
  // the newest copy of one account (another server may have changed it)
  async fetchUser(key) {
    try {
      const d = await this.req('GET', `${this.api}/users/${key}`);
      const p = plain(d);
      return { user: JSON.parse(p.data), updated: p.updated || 0 };
    } catch { return null; }
  }
  getUser(key) { return this.users[key] || null; }
  deleteUser(key) { this.del('users', key); this.deleteUserSessions(key); }

  loadSessions() { return this.sessions; }
  putSession(hash, user, expires) { this.sessions[hash] = { user, expires }; this.put('sessions', hash, { user, expires }); }
  deleteSession(hash) { delete this.sessions[hash]; this.del('sessions', hash); }
  deleteUserSessions(key) {
    for (const [h, s] of Object.entries(this.sessions)) if (s.user === key) this.deleteSession(h);
  }

  getBan(key) {
    const b = this.banList[key];
    if (!b) return null;
    if (b.until && b.until < Date.now()) { this.unban(key); return null; }
    return b;
  }
  ban(key, reason, until = null) {
    const b = { reason: String(reason || ''), until, at: Date.now() };
    this.banList[key] = { key, ...b };
    this.put('bans', key, b);
  }
  unban(key) { delete this.banList[key]; this.del('bans', key); }
  bans() { return Object.values(this.banList).sort((a, b) => b.at - a.at); }

  report(reporter, target, reason, context) {
    this.put('reports', randomId(), { at: Date.now(), reporter, target, reason: String(reason || '').slice(0, 300), context: String(context || '').slice(0, 4000), done: false });
  }
  async openReports() {
    return (await this.query('reports', 'done', 'EQUAL', false)).map((d) => ({ id: idOf(d), ...plain(d) })).sort((a, b) => a.at - b.at);
  }
  closeReport(id) {
    this.write({ update: { name: this.name('reports', String(id)), fields: { done: enc(true) } }, updateMask: { fieldPaths: ['done'] } });
  }
  audit(kind, user, info) {
    const hour = Math.floor(Date.now() / 3600000);
    if (this.auditCount.hour !== hour) this.auditCount = { hour, n: 0 };
    if (++this.auditCount.n > AUDIT_PER_HOUR) return;
    this.put('audit', randomId(), { at: Date.now(), kind, user: user || null, info: info ? JSON.stringify(info).slice(0, 2000) : null });
  }
  async recentAudit(n = 50) {
    return (await this.query('audit', null, null, null, 'at', n)).map(plain);
  }

  migrateJson() { return 0; }
  backup() { return null; } // Firestore keeps its own copies; nothing to do here

  async close() {
    clearInterval(this.flushTimer);
    clearInterval(this.banTimer);
    for (let i = 0; i < 5 && (this.queue.size || this.flushing); i++) await this.flush();
  }
}
