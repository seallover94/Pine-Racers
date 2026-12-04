# Pine Rush

A low-poly arcade kart racer that runs in the browser. Drift through a pine forest and over a snowy ridge, race AI or friends online, and upgrade your car in the garage.

## Play it on your computer

You need [Node.js](https://nodejs.org) 18 or newer.

```bash
git clone https://github.com/seallover94/Pine-Racers.git
cd Pine-Racers
npm install
npm start
```

Then open **http://localhost:3000**. The server also prints a `http://192.168.x.x:3000` address that other devices on the same Wi-Fi can open to join online races.

## Controls

| Action | Keyboard | Controller |
| --- | --- | --- |
| Gas | W / ↑ | RT |
| Brake / reverse | S / ↓ | LT |
| Steer | A D / ← → | Left stick |
| Drift (hold) | Space | RB or A |
| Use item | E | LB or X |
| Change camera | C | Y |
| Look back | Q | B |
| Pause | Esc / P | Start |

**Drifting:** at speed, press and hold drift while steering. Sparks charge from blue to orange to purple. Let go for a mini-turbo; the longer the charge, the bigger the boost. Steering into the drift tightens it and charges faster; steering out widens it.

## What's in the game

- **Tracks:** Whispering Pines (forest loop with a timber lake bridge) and Sawmill Ridge (snow, a tunnel through the ridge, and a narrow suspension bridge over a ravine).
- **Modes:** Grand Prix against 0–7 AI (Easy / Medium / Hard), Time Trial with per-track leaderboards, Free Drive, and online rooms with chat, quick match, and AI fill.
- **Garage:** four cars (Pine Rally, Ridge Muscle, Moss Buggy, Timber Truck), nine paints, and three upgrade levels each for Engine, Tyres and Brakes, bought with coins earned by racing.
- **Fair leaderboards:** upgrades are switched off in Time Trial, and impossible lap times are rejected by the server.
- **Items:** Nitro, Pine cone (rolls down the road at the car ahead), Oil slick, and Shield.
- **World:** breakable fences and bushes, solid trees and boulders, water that slows you down, boost pads, and item boxes.
- **Cameras:** chase, hood and cockpit.
- **Settings:** graphics (low-poly or detailed style, quality, shadows, render scale, FOV), audio, controls, camera, and gameplay.
- **Sound:** all generated live in the browser, including the engine, drift screech, boosts and a looping soundtrack.
- **Accounts:** optional sign-in. Passwords are hashed with scrypt and logins are rate limited. Guests keep coins in their browser.

## Test version on GitHub Pages (single-player)

Every push to `main` publishes the `public/` folder to GitHub Pages at **https://seallover94.github.io/Pine-Racers/**. GitHub Pages can't run the server, so that version is single-player: Grand Prix, Time Trial, Free Drive and the Garage all work, and coins, upgrades and best laps are saved in the player's browser. Online play, accounts and shared leaderboards are switched off there. To try that mode on your own computer, open `http://localhost:3000/?offline`.

One-time setup: in the repository go to **Settings → Pages**, and under **Build and deployment → Source** choose **GitHub Actions**.

## Put it online (full version)

The repo includes `render.yaml` for [Render](https://render.com): create a new **Blueprint** from this repository and it will run `npm install` and `npm start`. Online play works over the same address (WebSockets are supported).

Accounts and leaderboard times are saved as JSON files in `data/` (or the folder set by the `DATA_DIR` environment variable). On hosts without a persistent disk, such as Render's free plan, those files are wiped on every redeploy. Attach a disk and point `DATA_DIR` at it to keep them.

## Tests

```bash
npm test
```

There are 44 checks: track geometry, driving physics, every part of drifting (start window, charge stages, steering into or out of the drift, releases at each stage, cancels, wall hits, S-curves, different frame rates), clean AI laps for every car on both tracks, obstacles, boost pads, and the server's accounts, purchases and leaderboard.

## Project layout

```
server.js                 HTTP + WebSocket server: accounts, leaderboards, rooms
public/index.html         Page and menus
public/css/style.css      Styling
public/js/shared/         Code shared by the game and the tests
  tracks.js               Track shapes, terrain, props, item boxes
  physics.js              Driving, drifting, mini-turbos, collisions
  ai.js                   Computer drivers
  cars.js                 Cars, paints, upgrades
public/js/client/         Browser-only code
  main.js                 Menus, garage, settings, lobby
  race.js                 The race loop, items, cameras, effects, online sync
  world.js                Builds the 3D scene
  carmesh.js              Car models
  hud.js, audio.js, input.js, net.js, store.js, settings.js
test/run-tests.js         Automated tests
```
