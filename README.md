# PHASE

A five-level platformer in black and amber. Every tile belongs to one of two
overlaid planes, and one button swaps which plane is in front of you — the
world slides through you and what was background becomes the floor you stand on.

Built with Three.js. No asset files, no audio files, no dependencies beyond
`three`.

## Play

```bash
npm install
npm run dev      # http://localhost:5173
```

| key | |
|---|---|
| arrows / WASD | move |
| space / W / up | jump (hold for height) |
| **shift / X** | **swap the planes** |
| R | restart level |
| M | mute |

The toggle is instant, unlimited, and works mid-air. Toggling while standing on
a tile that goes behind you drops you. Catching a ledge by toggling on the way
down is the intended skill move.

Level 1 is a plain warm-up. Level 2 is where the floor stops being there.

## How it is built

Simulation is pure and headless-testable; Three.js only draws.

| file | |
|---|---|
| `src/grid.js` | dual-plane level parsing and spatial queries |
| `src/physics.js` | AABB player, coyote time, jump buffer, phase push-out, movers |
| `src/game.js` | run and level clocks, state machine |
| `src/levels.js` | the five levels as two ASCII grids each |
| `src/scene.js` | tiles, two depth planes, phase swap |
| `src/visuals.js` | player, trail, hazards, movers |
| `src/camera.js` | follow rig (never rotates) |
| `src/audio.js` | synthesized WebAudio, no files |
| `src/ui.js` | HUD, level cards, transitions |
| `src/main.js` | the loop and input |

## Checks

```bash
npm test                 # 94 unit tests
node tools/playtest.js   # proves each level is completable, by playing it
npm run shot -- 2        # screenshot a level to shots/
npm run drive            # headless browser assertions against the real page
```

`tools/playtest.js` is a beam search over the real physics. A found witness
proves a level **is** completable. The absence of one proves nothing, so it
reports `UNVERIFIED`, never `UNPLAYABLE`.

## Adding a level

A level is `{name, amber: [...], black: [...], movers: [], hint?, mirrorPhase?}`.
Each string is a row; row 0 is the top. Exactly one `P` and one `G` across both
grids.

| | |
|---|---|
| `.` | empty |
| `#` | solid, in whichever grid it appears |
| `^` | hazard — never solid, lethal in both planes, max 2 in a row, must rest on solid |
| `P` | player start |
| `G` | goal |

Levels must be at least 15 tiles wide and 14 rows tall or the follow camera
cannot frame them without showing past the edges. `mirrorPhase` copies the amber
solids into the black plane, which is how level 1 stays safe to toggle in.
