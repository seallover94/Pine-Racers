// Talking to the server: REST for accounts, WebSocket for everything live.

const TOKEN_KEY = 'pr_token';

export const api = {
  token: localStorage.getItem(TOKEN_KEY),
  setToken(t) {
    this.token = t;
    if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY);
  },
  async call(method, path, body) {
    const res = await fetch('/api/' + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(this.token ? { Authorization: 'Bearer ' + this.token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = {};
    try { data = await res.json(); } catch { /* ignore */ }
    if (!res.ok) { const e = new Error(data.error || 'Could not reach the server'); e.status = res.status; throw e; }
    return data;
  },
};

export class Net {
  constructor() {
    this.ws = null;
    this.handlers = new Map();
    this.offset = 0;
    this.samples = [];
    this.connected = false;
    this.wantOpen = false;
    this.retry = 0;
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(fn);
    return () => this.handlers.get(type).delete(fn);
  }

  emit(type, msg) {
    const set = this.handlers.get(type);
    if (set) for (const fn of [...set]) fn(msg);
  }

  connect() {
    this.wantOpen = true;
    if (this.ws && this.ws.readyState <= 1) return;
    const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
    const ws = (this.ws = new WebSocket(url));
    ws.onopen = () => {
      this.retry = 0;
      this.connected = true;
      ws.send(JSON.stringify({ t: 'auth', token: api.token }));
      this.pingNow();
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.pingNow(), 2000);
      this.emit('open', {});
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.t === 'pong') {
        const now = Date.now();
        const rtt = now - msg.c;
        this.samples.push({ rtt, off: msg.s - (msg.c + rtt / 2) });
        if (this.samples.length > 8) this.samples.shift();
        // trust the samples with the lowest round-trip time most
        const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, 3);
        this.offset = best.reduce((s, x) => s + x.off, 0) / best.length;
        this.rtt = best[0].rtt;
        return;
      }
      if (msg.t === 'hello') { this.offset = msg.serverTime - Date.now(); }
      this.emit(msg.t, msg);
    };
    ws.onclose = () => {
      this.connected = false;
      clearInterval(this.pingTimer);
      this.emit('close', {});
      if (this.wantOpen) {
        this.retry++;
        setTimeout(() => this.connect(), Math.min(5000, 500 * this.retry));
      }
    };
    ws.onerror = () => {};
  }

  disconnect() {
    this.wantOpen = false;
    if (this.ws) this.ws.close();
    this.ws = null;
  }

  pingNow() { this.send({ t: 'ping', c: Date.now() }); }

  send(msg) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  serverNow() { return Date.now() + this.offset; }
}
