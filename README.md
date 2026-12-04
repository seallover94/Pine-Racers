# Pine Rush

A low-poly 3D kart racer that runs in the browser (computer only): a lobby with
rooms and chat, up to 8 racers with AI, items or pure racing, drifting with
mini-turbos, cups, time trial, weather, ranked online races, cars to buy and
upgrade.

## Run it

Needs Node.js 18 or newer.

```
npm install
npm start
```

Then open http://localhost:3000. Friends on the same network can join with
your computer's address (for example http://192.168.1.20:3000).

Accounts are saved in `data/` (created on first run, never committed).

## Where things are

- `server/`: the web and WebSocket server, accounts, lobby and rooms
- `shared/`: code used by both the server and the browser: physics, tracks,
  the race referee, AI drivers, cars and items, cups, weather, ranked ratings
- `public/`: the game in the browser (three.js), menus, HUD, sound
- `public/assets/`: music, sound effects and car models (see `CREDITS.txt`)
