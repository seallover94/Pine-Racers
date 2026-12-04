// WebSocket connection to the game server for online rooms.
import { account } from './store.js';

export class Net {
  constructor() {
    this.ws = null;
    this.handlers = {};
    this.id = null;
    this.clockOffset = 0; // serverTime - localTime
  }
  on(type, fn) { (this.handlers[type] ||= new Set()).add(fn); return () => this.handlers[type].delete(fn); }
  emit(type, msg) { for (const fn of this.handlers[type] || []) fn(msg); }

  connect() {
    return new Promise((resolve, reject) => {
      if (this.ws && this.ws.readyState === 1) return resolve();
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${location.host}`);
      this.ws = ws;
      const timeout = setTimeout(() => reject(new Error('Could not reach the server.')), 6000);
      ws.onopen = () => {
        clearTimeout(timeout);
        const p = account.profile;
        this.send({ t: 'auth', token: account.token, guest: account.guestName, car: p.car, paint: p.paint });
        this.ping();
        resolve();
      };
      ws.onerror = () => { clearTimeout(timeout); reject(new Error('Could not reach the server.')); };
      ws.onclose = () => { this.emit('close', {}); };
      ws.onmessage = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === 'hello' || m.t === 'me') this.id = m.id;
        if (m.t === 'pong') {
          const now = Date.now();
          const rtt = now - m.c;
          this.clockOffset = m.s + rtt / 2 - now;
        }
        this.emit(m.t, m);
      };
    });
  }
  ping() { this.send({ t: 'ping', c: Date.now() }); }
  send(m) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }
  serverNow() { return Date.now() + this.clockOffset; }
  close() { if (this.ws) { this.ws.onclose = null; this.ws.close(); this.ws = null; } }
}
