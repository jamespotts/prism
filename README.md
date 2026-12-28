# PRISM

PRISM is a luminous stained-glass / liquid-light Breakout — a single self-contained HTML game rendered in WebGL2 with fully synthesized Web Audio. Glowing crystal bricks hover over living, rippling water, refractors split light into shards and extra balls, and every break rings out as a pentatonic crystal chime. It is one file, with zero external assets and zero build step: open it and play.

## Play

Open `prism/index.html` directly in a modern browser.

No build step, npm install, server, or external assets are needed. The game is one self-contained HTML file (~40 KB) using WebGL2 and the Web Audio API.

On the title screen, the word **PRISM** is assembled from glowing crystal bricks hovering over living water. Starting launches an orb straight through the letters, shattering them into cascading shards and ripples as Level 1 rises onto the board.

## Features

- **Living arena** — a dark, wet obsidian-water surface with live interactive ripples, soft bloom, glow and caustic reflections, and glass-shard particles that splash into the surface.
- **Three kinds of brick** — normal bricks (N), cracked-armored bricks (A, 2 HP), and refractor prisms (R) with a crystalline beveled look. Refractors split light, always drop a pulse power-up, can spawn an extra ball, and trigger hit-stop and camera shake.
- **Fluid paddle and untunnelable physics** — spring-damped paddle motion with magnetic/edge glow, and sub-stepped ball physics so fast balls cannot tunnel through bricks. Multi-ball chaos is supported, up to 6 balls.
- **Synthesized audio** — a fully synthesized Web Audio soundtrack: an ambient synthwave score whose intensity follows gameplay, harmonic pentatonic crystal chimes that rise in pitch with combo streaks, a tight sub-bass paddle thump, and crisp glass-shatter bursts.
- **Combo scoring** — each brick break increments the combo, and the score multiplier grows with the combo streak, up to 5x. The HUD shows score, lives (3), level, and combo.
- **Falling prism power-ups** — catch them with the paddle to duplicate balls, widen the paddle, dilate time, or pulse-damage nearby bricks.
- **Five levels to clear** — win by clearing all 5; losing all 3 lives ends the game.

## How to Play

Move the paddle to intercept the orb, launch it, and break bricks to clear each level. Catch falling prisms with the paddle to collect power-ups, and keep your combo streak alive to grow your score multiplier. You have 3 lives — losing all of them ends the game.

### Controls

| Input | Action |
| --- | --- |
| Mouse / touch / pointer | Move the paddle |
| Click / tap | Launch |
| Arrow Left / Arrow Right or A / D | Move the paddle |
| Space | Start or launch |
| P or Escape | Pause |
| M | Mute |
| F | Fullscreen |
| On-screen buttons | Start, Pause, Mute, Fullscreen |

## Levels

| Level | Name |
| --- | --- |
| 1 | Ember Gate |
| 2 | Tide Prism |
| 3 | Cracked Reef |
| 4 | Refractor Choir |
| 5 | Obsidian Crown |

Clearing all 5 levels wins the game and shows the victory screen. Losing all 3 lives ends the game and shows the game-over screen.

## Power-ups

Power-ups fall as prisms — catch one with the paddle to collect it.

| Power-up | Effect |
| --- | --- |
| multi | Duplicates balls (up to 6) |
| wide | Paddle 1.6x wider for 12 seconds |
| warp | Slow-warp time dilation for 8 seconds |
| pulse | Damages the 8 bricks nearest the paddle |

Refractors always drop pulse. Other bricks drop a random power-up about 20% of the time.

## Tech Details

- **WebGL2 shaders** for water, ripples, bloom, and crystal bricks.
- **Web Audio API synthesis** for the soundtrack and all sound effects — no audio files.
- **Sub-stepped physics** for fast, untunnelable balls, with hit-stop and camera shake on heavy breaks.
- **No dependencies, no network calls** — the entire game is `prism/index.html`.

## Public API

The game exposes `window.PRISM`, version **1.0.0**.

- `PRISM.start()` — start the game.
- `PRISM.state()` — returns an object with `screen`, `score`, `lives`, `level`, `combo`, `multiplier`, `bricksRemaining`, `ballCount`, `paused`, `muted`, `paddleWidth`, `slowmo`, and `wide`.
- `PRISM.LEVELS` — the level definitions.
- `PRISM.debug` — helpers: `setLives`, `setScore`, `setLevel`, `launch`, `dropBall`, `breakBrick`, `breakAllBricks`, `spawnPowerup`, `applyPowerup`, `getBricks`, and `titleBricks`.

```js
PRISM.start();
const state = PRISM.state();
```

## Tests

The verification suite lives at `prism/tests/test_prism.mjs` — Node ESM with Playwright. It runs 14 checks covering self-containment, the `PRISM`/`LEVELS` contract, title rendering and WebGL2, the start shatter, gameplay screenshots, `debug.breakBrick`, all four power-ups, pause/mute, Space/mouse input, game-over and victory flows, and zero page/console errors.

Run it from the `prism/` directory:

```bash
node tests/test_prism.mjs
```

It requires Node and Playwright with a Chromium build. Headless WebGL2 needs SwiftShader/Xvfb in this container, which the suite handles automatically. Exit code 0 means all checks passed.

On every push, GitHub runs that suite and a second set in `tests/playwright/`, which plays the game in Chromium and WebKit as a desktop, an Android phone, an iPhone and an iPad. It keeps the pictures they make for three days under the run's Artifacts. To run them on your own machine:

```bash
npm install --no-save @playwright/test
npx playwright install chromium webkit
npx playwright test -c tests/playwright/playwright.config.mjs
```

## Project Layout

| Path | Contents |
| --- | --- |
| `prism/index.html` | The whole game |
| `prism/tests/test_prism.mjs` | Verification suite |
| `prism/tests/playwright/` | Checks in Chromium and WebKit, on four screens |
| `prism/shots/` | Locally generated screenshots (gitignored) |

## Credits

Author: James Potts.