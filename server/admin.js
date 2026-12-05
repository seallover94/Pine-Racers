// Moderator tools, run from a terminal (works while the game is running):
//   npm run admin -- reports                 open reports, with the chat around them
//   npm run admin -- resolve <id>            mark a report as dealt with
//   npm run admin -- ban <user> [days] [reason...]   ban (no days = forever); signs them out within 15 s
//   npm run admin -- unban <user>
//   npm run admin -- bans                    everyone banned
//   npm run admin -- user <user>             one player's account (coins, cars, rating)
//   npm run admin -- log [n]                 recent security events (failed logins, rejected times...)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// works on SQLite (data/) and, with STORE=firestore, on Firestore (sign in with gcloud first)
const store = await openStore(process.env.DATA_DIR || path.join(ROOT, 'data'));
const [cmd, ...args] = process.argv.slice(2);
const key = (s) => String(s || '').toLowerCase();
const when = (t) => (t ? new Date(t).toISOString().replace('T', ' ').slice(0, 16) : 'never');
const userRow = (k) => store.getUser(k);

switch (cmd) {
  case 'reports': {
    const list = await store.openReports();
    if (!list.length) console.log('No open reports.');
    for (const r of list) {
      console.log(`\n#${r.id}  ${when(r.at)}  ${r.reporter} reported ${r.target}: ${r.reason || ''}`);
      if (r.context) console.log(r.context.split('\n').map((l) => '    ' + l).join('\n'));
    }
    break;
  }
  case 'resolve': store.closeReport(String(args[0])); console.log('Report', args[0], 'resolved.'); break;
  case 'ban': {
    const k = key(args[0]);
    if (!userRow(k)) { console.log('No such player:', args[0]); break; }
    const days = Number(args[1]) > 0 ? Number(args[1]) : null;
    const reason = (days ? args.slice(2) : args.slice(1)).join(' ');
    store.ban(k, reason, days ? Date.now() + days * 864e5 : null);
    store.deleteUserSessions(k);
    store.audit('ban', k, { reason, days, by: 'admin' });
    console.log(`Banned ${k}${days ? ` for ${days} days` : ' forever'}. They are signed out within 15 seconds.`);
    break;
  }
  case 'unban': store.unban(key(args[0])); store.audit('unban', key(args[0]), { by: 'admin' }); console.log('Unbanned', key(args[0])); break;
  case 'bans':
    for (const b of store.bans()) console.log(`${b.key.padEnd(16)} until ${b.until ? when(b.until) : 'forever'}  ${b.reason || ''}`);
    break;
  case 'user': {
    const row = userRow(key(args[0]));
    if (!row) { console.log('No such player'); break; }
    const u = row;
    console.log({ username: u.username, created: when(u.created), coins: u.coins, owned: u.owned, rating: u.rating, ranked: `${u.rankedGames} races, ${u.rankedWins} wins`, stats: u.stats, banned: !!store.getBan(key(args[0])) });
    break;
  }
  case 'log':
    for (const a of await store.recentAudit(Number(args[0]) || 40)) console.log(`${when(a.at)}  ${a.kind.padEnd(12)} ${(a.user || '-').padEnd(16)} ${a.info || ''}`);
    break;
  default:
    console.log('Commands: reports | resolve <id> | ban <user> [days] [reason] | unban <user> | bans | user <user> | log [n]');
}
await store.close();
