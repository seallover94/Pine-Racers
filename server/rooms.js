// Lobby, rooms, chat and the server side of a race (bots, items, results).
import crypto from 'node:crypto';
import { MAX_PLAYERS, TICK_RATE, CARS, PAINT_COLORS, MODES, LAP_OPTIONS, BOT_DIFFICULTY, cleanStyle } from '../shared/config.js';
import { TRACK_DEFS, DEFAULT_TRACK } from '../shared/track.js';
import { RaceSim } from '../shared/race-sim.js';
import { WEATHER } from '../shared/weather.js';
import { RANKED_RULES, MIN_RANKED_PLAYERS } from '../shared/ranked.js';

const randomTrack = () => { const ids = Object.keys(TRACK_DEFS); return ids[Math.floor(Math.random() * ids.length)]; };

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

let nextClientId = 1;

export class Lobby {
  constructor(accounts) {
    this.accounts = accounts;
    this.clients = new Set();
    this.rooms = new Map(); // id -> Room
    this.listDirty = false;
    setInterval(() => this.tick(), 1000 / TICK_RATE);
    setInterval(() => { if (this.listDirty) { this.listDirty = false; this.pushRoomList(); } }, 300);
  }

  connect(ws, ip) {
    const c = { id: nextClientId++, ws, ip, user: null, name: null, room: null, car: 'sports', color: PAINT_COLORS[0], ready: false, chatAt: 0 };
    this.clients.add(c);
    this.send(c, { t: 'hello', id: c.id, serverTime: Date.now() });
    return c;
  }

  send(c, msg) {
    if (c.ws.readyState === 1) c.ws.send(JSON.stringify(msg));
  }

  disconnect(c) {
    if (c.room) c.room.removeClient(c);
    this.clients.delete(c);
  }

  roomList() {
    return [...this.rooms.values()].filter((r) => !r.private).map((r) => r.summary());
  }

  pushRoomList() {
    const list = this.roomList();
    for (const c of this.clients) if (c.user && !c.room) this.send(c, { t: 'rooms', list });
  }

  newCode() {
    let code;
    do {
      code = '';
      for (let i = 0; i < 5; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    } while ([...this.rooms.values()].some((r) => r.code === code));
    return code;
  }

  handle(c, msg) {
    if (!msg || typeof msg.t !== 'string') return;
    if (msg.t === 'ping') { this.send(c, { t: 'pong', c: msg.c, s: Date.now() }); return; }
    if (msg.t === 'auth') {
      const key = this.accounts.check(msg.token);
      if (!key) { this.send(c, { t: 'authFail' }); return; }
      // Only one connection per account: kick an older one
      for (const o of this.clients) {
        if (o !== c && o.user === key) {
          this.send(o, { t: 'kicked', msg: 'You signed in somewhere else.' });
          try { o.ws.close(); } catch { /* ignore */ }
        }
      }
      const p = this.accounts.profile(key);
      c.user = key; c.name = p.username; c.car = p.car; c.color = p.color; c.style = p.style;
      this.send(c, { t: 'authed', profile: p });
      this.send(c, { t: 'rooms', list: this.roomList() });
      return;
    }
    if (!c.user) return; // everything else needs a signed-in player
    const room = c.room;
    switch (msg.t) {
      case 'rooms': this.send(c, { t: 'rooms', list: this.roomList() }); break;
      case 'create': {
        if (room) room.removeClient(c);
        const name = cleanText(msg.name, 28) || `${c.name}'s room`;
        const r = new Room(this, this.newCode(), name, !!msg.private);
        this.rooms.set(r.id, r);
        r.addClient(c);
        break;
      }
      case 'ranked': {
        if (room && room.ranked && room.state === 'lobby') break;
        if (room) room.removeClient(c);
        let r = [...this.rooms.values()].find((x) => x.ranked && x.state === 'lobby' && x.clients.length < MAX_PLAYERS);
        if (!r) {
          r = new Room(this, this.newCode(), 'Ranked race', false, { ranked: true });
          this.rooms.set(r.id, r);
        }
        r.addClient(c);
        break;
      }
      case 'join': {
        let r = null;
        if (msg.code) {
          const code = String(msg.code).toUpperCase().trim();
          r = [...this.rooms.values()].find((x) => x.code === code);
        } else if (msg.id) r = this.rooms.get(msg.id);
        if (!r) { this.send(c, { t: 'error', msg: 'Room not found. Check the code.' }); break; }
        if (r === room) break;
        if (r.state !== 'lobby') { this.send(c, { t: 'error', msg: 'That race has already started. Try again in a moment.' }); break; }
        if (r.clients.length >= MAX_PLAYERS) { this.send(c, { t: 'error', msg: 'That room is full.' }); break; }
        if (room) room.removeClient(c);
        r.addClient(c);
        break;
      }
      case 'leave': if (room) room.removeClient(c); this.send(c, { t: 'left' }); this.send(c, { t: 'rooms', list: this.roomList() }); break;
      case 'ride': {
        if (this.accounts.owns(c.user, msg.car)) c.car = msg.car; // only cars you've bought
        if (/^#[0-9a-fA-F]{6}$/.test(msg.color || '')) c.color = msg.color.toLowerCase();
        if (msg.style) c.style = cleanStyle(msg.style);
        this.accounts.setRide(c.user, c.car, c.color, c.style);
        if (room && room.state === 'lobby') room.pushState();
        break;
      }
      default:
        if (room) room.handle(c, msg);
    }
  }

  removeRoom(r) {
    this.rooms.delete(r.id);
    this.listDirty = true;
  }

  tick() {
    for (const r of this.rooms.values()) r.tick();
  }
}

function cleanText(s, max) {
  return String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max);
}

class Room {
  constructor(lobby, code, name, isPrivate, { ranked = false } = {}) {
    this.lobby = lobby;
    this.id = crypto.randomUUID().slice(0, 8);
    this.code = code;
    this.name = name;
    this.private = isPrivate;
    this.clients = [];
    this.hostId = null;
    this.state = 'lobby';
    this.settings = { mode: 'items', laps: 3, bots: true, diff: 'medium', track: DEFAULT_TRACK, weather: 'clear' };
    // ranked rooms have fixed rules and start by themselves when everyone is ready
    this.ranked = ranked;
    this.countdownAt = 0;
    if (ranked) this.settings = { ...RANKED_RULES, track: randomTrack(), ranked: true };
    this.race = null;
  }

  summary() {
    return {
      id: this.id, name: this.name, players: this.clients.length, max: MAX_PLAYERS,
      mode: this.settings.mode, laps: this.settings.laps, state: this.state, track: this.ranked ? 'Random track' : TRACK_DEFS[this.settings.track].info.name, ranked: this.ranked,
      host: this.clients.find((c) => c.id === this.hostId)?.name || '',
    };
  }

  view() {
    return {
      id: this.id, code: this.code, name: this.name, private: this.private,
      hostId: this.hostId, state: this.state, settings: this.settings, ranked: this.ranked,
      startsIn: this.countdownAt ? Math.max(0, this.countdownAt - Date.now()) : 0,
      players: this.clients.map((c) => ({ id: c.id, name: c.name, car: c.car, color: c.color, style: c.style, ready: c.ready, host: c.id === this.hostId })),
    };
  }

  broadcast(msg) {
    const s = JSON.stringify(msg);
    for (const c of this.clients) if (c.ws.readyState === 1) c.ws.send(s);
  }

  pushState() {
    this.broadcast({ t: 'room', room: this.view() });
    this.lobby.listDirty = true;
  }

  system(text) { this.broadcast({ t: 'chat', sys: true, text }); }

  addClient(c) {
    c.room = this;
    c.ready = false;
    this.clients.push(c);
    if (!this.hostId) this.hostId = c.id;
    this.pushState();
    this.system(`${c.name} joined the room.`);
  }

  removeClient(c) {
    const i = this.clients.indexOf(c);
    if (i < 0) return;
    this.clients.splice(i, 1);
    c.room = null;
    c.ready = false;
    if (this.race) this.race.removeHuman(c);
    if (this.clients.length === 0) { this.race = null; this.lobby.removeRoom(this); return; }
    if (this.hostId === c.id) {
      this.hostId = this.clients[0].id;
      this.system(`${this.clients[0].name} is now the host.`);
    }
    this.system(`${c.name} left.`);
    this.pushState();
  }

  handle(c, msg) {
    const isHost = c.id === this.hostId;
    switch (msg.t) {
      case 'settings':
        if (!isHost || this.state !== 'lobby' || this.ranked) return;
        if (MODES[msg.mode]) this.settings.mode = msg.mode;
        if (LAP_OPTIONS.includes(msg.laps)) this.settings.laps = msg.laps;
        if (typeof msg.bots === 'boolean') this.settings.bots = msg.bots;
        if (BOT_DIFFICULTY[msg.diff]) this.settings.diff = msg.diff;
        if (TRACK_DEFS[msg.track]) this.settings.track = msg.track;
        if (WEATHER[msg.weather] || msg.weather === 'random') this.settings.weather = msg.weather;
        if (typeof msg.name === 'string' && cleanText(msg.name, 28)) this.name = cleanText(msg.name, 28);
        this.pushState();
        break;
      case 'ready':
        if (this.state !== 'lobby') return;
        c.ready = !!msg.v;
        this.pushState();
        break;
      case 'chat': {
        const now = Date.now();
        if (now - c.chatAt < 600) return;
        const text = cleanText(msg.text, 160);
        if (!text) return;
        c.chatAt = now;
        this.broadcast({ t: 'chat', from: c.name, color: c.color, text });
        break;
      }
      case 'kick': {
        if (!isHost || this.state !== 'lobby' || this.ranked) return;
        const target = this.clients.find((x) => x.id === msg.id && x !== c);
        if (target) {
          this.removeClient(target);
          this.lobby.send(target, { t: 'left', msg: 'The host removed you from the room.' });
          this.lobby.send(target, { t: 'rooms', list: this.lobby.roomList() });
        }
        break;
      }
      case 'start': {
        if (!isHost || this.state !== 'lobby' || this.ranked) return;
        const notReady = this.clients.filter((x) => x.id !== this.hostId && !x.ready);
        if (notReady.length) {
          this.lobby.send(c, { t: 'error', msg: `Waiting for ${notReady.map((x) => x.name).join(', ')} to be ready.` });
          return;
        }
        this.startRace();
        break;
      }
      default:
        if (this.race) this.race.handle(c, msg);
    }
  }

  startRace() {
    this.state = 'racing';
    if (this.ranked) {
      this.settings.track = randomTrack(); // a fresh track (and weather) every ranked race
      this.rankedField = this.clients.map((c) => ({ client: c, key: c.user, name: c.name }));
    }
    const humans = this.clients.map((c) => ({ client: c, name: c.name, car: c.car, color: c.color, style: c.style }));
    this.race = new RaceSim(this.settings, humans, {
      now: () => Date.now(),
      sendTo: (c, msg) => this.lobby.send(c, msg),
      broadcast: (msg, except) => {
        const s = JSON.stringify(msg);
        for (const c of this.clients) if (c !== except && c.ws.readyState === 1) c.ws.send(s);
      },
      onEnd: (results) => this.endRace(results),
      onRecord: (c, place, best, trackId, field, laps) => {
        if (!c.user) return;
        const coins = this.lobby.accounts.recordRace(c.user, place, best, trackId, field, laps);
        this.lobby.send(c, { t: 'profile', profile: this.lobby.accounts.profile(c.user), coins });
      },
    });
    this.pushState();
  }

  endRace(results) {
    this.broadcast({ t: 'results', results });
    if (this.ranked && this.rankedField) this.rate(results);
    this.race = null;
    this.state = 'lobby';
    for (const c of this.clients) c.ready = false;
    this.pushState();
  }

  // Ratings after a ranked race. Players are ranked by finishing place;
  // anyone who left during the race counts as finishing behind everyone.
  rate(results) {
    const field = this.rankedField;
    this.rankedField = null;
    if (field.length < MIN_RANKED_PLAYERS) return;
    const placeOf = (p) => results.find((r) => !r.bot && r.name === p.name)?.place ?? 99;
    const order = [...field].sort((a, b) => placeOf(a) - placeOf(b));
    const list = order.map((p, i) => ({ key: p.key, place: placeOf(p) === 99 ? field.length : i + 1 }));
    const res = this.lobby.accounts.applyRanked(list);
    for (const p of field) {
      const r = res[p.key];
      if (!r) continue;
      this.lobby.send(p.client, { t: 'rated', ...r, place: list.find((x) => x.key === p.key).place, field: field.length, profile: this.lobby.accounts.profile(p.key) });
    }
  }

  tick() {
    if (this.race) this.race.tick();
    // ranked: start 5 s after everyone (at least two players) is ready
    if (this.ranked && this.state === 'lobby') {
      const go = this.clients.length >= MIN_RANKED_PLAYERS && this.clients.every((c) => c.ready);
      if (go && !this.countdownAt) {
        this.countdownAt = Date.now() + 5000;
        this.system('Everyone is ready. The ranked race starts in 5 seconds.');
        this.pushState();
      } else if (!go && this.countdownAt) {
        this.countdownAt = 0;
        this.system('Start cancelled: waiting for everyone to be ready.');
        this.pushState();
      } else if (go && Date.now() >= this.countdownAt) {
        this.countdownAt = 0;
        this.startRace();
      }
    }
  }
}
