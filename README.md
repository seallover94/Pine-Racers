# Pine Rush

A low-poly 3D kart racer that runs in the browser on computers, phones and
tablets: a lobby with
rooms and chat, up to 8 racers with AI, items or pure racing, drifting with
mini-turbos, cups, time trial, weather, ranked online races, cars to buy and
upgrade.

## Run it

Needs Node.js 22.13 or newer (it uses Node's built-in SQLite).

```
npm install
npm start
```

Then open http://localhost:3000. Friends on the same network can join with
your computer's address (for example http://192.168.1.20:3000).

Accounts are saved in a SQLite database in `data/` (created on first run,
never committed). A copy is saved every day in `data/backups/` and the last 7
are kept. Old `users.json` saves are moved into the database automatically.

## Controls

You can drive with a keyboard, a controller or a touch screen, and switch between them at any time.

| | Keyboard (change in Settings) | Controller | Touch |
| --- | --- | --- | --- |
| Accelerate | W / ↑ | RT or A | Automatic (or a Gas button) |
| Brake / reverse | S / ↓ | LT or B | BRAKE |
| Steer | A D / ← → | Left stick or D-pad | Slide your left thumb (or arrows, or tilt) |
| Drift (hold) | Shift | RB or LB | DRIFT |
| Use item | Space | X | ITEM |
| Change camera | C | Y | 🎥 |
| Back on the road | R | View | ↺ |
| Look behind | Q | R3 | – |
| Pause | Esc / P | Menu / Start | ❚❚ |

**Controllers:** Xbox, PlayStation, Switch Pro and most others work in Chrome, Edge, Firefox and Safari.
Press a button after connecting it. In menus, use the stick or D-pad to move, A to choose, B to go back,
and LB / RB to switch tabs.

**Phones and tablets:** hold the phone sideways. The touch buttons appear during a race; steering style,
auto-accelerate, button size and opacity are under Settings → Controls → Touch screen. Menus are drawn smaller
on small screens (adjust with Settings → Gameplay → Menu and HUD size), and a phone's first visit starts on
lighter graphics. On Android the game goes fullscreen when you start a race. On iPhone, tap Share →
**Add to Home Screen** and open it from there to play fullscreen.

## Putting it online

**Google Cloud Run (near-free, scales to zero):** see
[docs/CLOUD_RUN.md](docs/CLOUD_RUN.md). Accounts go in Firestore
(`STORE=firestore`), so nothing is lost when the server sleeps.

On a host with a disk that survives restarts (Railway, Fly.io, a VPS):

| Setting | Value | Why |
| --- | --- | --- |
| `TRUST_PROXY` | `1` | The host's proxy passes on each player's real address. Without this, sign-in limits treat every player as one person. |
| `DATA_DIR` | a folder on a persistent disk or volume, e.g. `/data` | Accounts must survive restarts and updates. |
| `PORT` | set by the host | |

Use the host's HTTPS address; the game switches to secure connections by
itself.

## Safety features

- **Online races are refereed by the server.** It counts every lap itself
  from where each car really is, ignores moves faster than any car can go
  (with an allowance for respawns), and disqualifies racers who keep trying.
  A player can't just claim to have finished.
- **Rewards from races run in the browser** (against the AI, time trials,
  cups, daily challenges) need a ticket the server hands out when the race
  starts. They are only paid if enough real time has passed for that race,
  races can't overlap, time-trial laps faster than physically possible are
  rejected, and these coins are capped at 4,000 a day.
- **Accounts:** passwords hashed with scrypt; at least 8 characters, and
  common passwords refused. Sign-in limits per address and per account,
  limited sign-ups per address, at most 10 devices signed in per account.
- **Moderation:** swearing is starred out of chat, slurs block the whole
  message, rude or staff-looking usernames and room names are refused, chat
  spammers are muted for 30 s. Players can mute others and report them; the
  report saves the room's recent chat for review. Ranked races between two
  accounts on the same internet connection don't count.
- **Server hardening:** strict Content-Security-Policy and other security
  headers, no path tricks to read server files, rate limits on every request
  and on game connection messages, connections from other websites refused,
  limits on connections per address, and an error in one request can't take
  the server down.

## Moderator commands

Run from the game's folder (also works while the game is running):

```
npm run admin -- reports                  # open reports with the chat around them
npm run admin -- resolve 3                # mark report #3 as dealt with
npm run admin -- ban SomePlayer 7 abuse   # ban for 7 days (leave out days = forever)
npm run admin -- unban SomePlayer
npm run admin -- bans                     # who is banned
npm run admin -- user SomePlayer          # coins, cars, rating
npm run admin -- log 50                   # recent security events
```

A ban signs the player out everywhere within 15 seconds.

## Where things are

- `server/`: the web and WebSocket server, accounts and database, lobby and
  rooms, security helpers, moderator commands
- `shared/`: code used by both the server and the browser: physics, tracks,
  the race referee, AI drivers, cars and items, cups, weather, ranked ratings,
  the chat filter
- `public/`: the game in the browser (three.js), menus, HUD, sound; `public/js/input.js`
  is keyboard and controller input, `public/js/touch.js` the touch controls
- `public/assets/`: music, sound effects and car models (see `CREDITS.txt`)
