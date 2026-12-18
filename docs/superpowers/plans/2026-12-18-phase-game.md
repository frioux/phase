# PHASE Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build PHASE, a five-level black-and-amber 2.5D Three.js platformer whose one extra button swaps which of two overlaid tile layers is solid.

**Architecture:** All simulation is pure and headless-testable: `grid.js` parses dual-layer ASCII levels and answers spatial queries, `physics.js` integrates an AABB player against those queries, `game.js` owns clocks and the state machine. Three.js lives only in `scene.js`, which reads simulation state and never mutates it. The tile layer for the inactive phase renders as a dim additive ghost, so the player can always see the world they are about to switch into.

**Tech Stack:** Vite, three@0.187, vanilla ES modules, `node --test` for simulation tests, Playwright (chromium already cached locally) for screenshot verification.

**Spec:** `docs/superpowers/specs/2026-12-18-phase-game-design.md`

## Global Constraints

- Node 26, ESM (`"type": "module"`). No TypeScript, no framework, no state library.
- Tile = 1 world unit. Player AABB = 0.6 × 0.9. Grid row 0 is the **top** row.
- Fixed timestep: 1/120 s, accumulator loop, clamped at 8 substeps per frame so a tab-out cannot spiral.
- Amber palette: background `#0a0800`, primary `#ffb000`. Nothing else is colored.
- Inactive phase renders at 12% alpha, additive blending, `depthWrite: false`. Ghost tiles are **never** collidable.
- Hazards are never solid and are **always** lethal and always visible, regardless of phase.
- Toggling is instant, unlimited, no cooldown, works mid-air.
- TUNING values (copy verbatim into `physics.js`): `GRAVITY 60`, `JUMP_V 17`, `MAX_FALL 35`, `MOVE_SPEED 7.5`, `GROUND_ACCEL 60`, `AIR_ACCEL 40`, `GROUND_FRICTION 50`, `AIR_FRICTION 5`, `COYOTE 0.10`, `JUMP_BUFFER 0.10`, `JUMP_CUT 0.4`, `CATCH_UP_MAX 0.45`, `DEATH_Y -8`.
- No `TODO`, no stub functions, no placeholder levels. Five finishable levels or it is not done.

## Review Focus

Each line is a failure a player will actually hit; the owning task carries its test.

1. **Player presses toggle while standing on their only support.** Must fall, die below the world, and respawn at level start with the level clock reset — never softlock, never fall forever.
2. **Toggle leaves the player embedded in a wall or floor corner.** Must be pushed out on the shortest axis, or upward when falling within `CATCH_UP_MAX`, and must never be ejected outside level bounds.
3. **Jump pressed on the exact landing frame, or held across a ledge.** Jump buffer must fire it on landing exactly once; holding jump must not produce a second jump without a fresh press.
4. **Frame gaps from tab-out or a slow machine.** The accumulator must clamp and simulation must not tunnel the player through a floor.
5. **Left and right held together, or toggle spammed at frame rate.** Horizontal input must cancel to zero, and toggle spam must not ratchet the player upward indefinitely.

---

### Task 1: Scaffold

**Files:**
- Create: `package.json`, `vite.config.js`, `index.html`, `.gitignore`, `src/main.js`, `test/smoke.test.js`

**Interfaces:**
- Produces: `npm run dev` serving on port 5173, `npm test` running `node --test test/`, `npm run shot` reserved for Task 11.

- [ ] **Step 1: Write `package.json`**

Scripts: `dev` = `vite`, `build` = `vite build`, `test` = `node --test test/`, `shot` = `node tools/shot.js`. Deps: `three@^0.187.0`. DevDeps: `vite@^7`, `playwright@^1.66`.

- [ ] **Step 2: Write `index.html`**

`<canvas id="c">` full-bleed, `#hud` overlay div, `#overlay` for cards. CSS: `html,body{margin:0;background:#0a0800;overflow:hidden}`, `#c{display:block;width:100vw;height:100vh;image-rendering:pixelated}`, monospace amber `#ffb000` text, plus a `::after` scanline gradient with `repeating-linear-gradient` and a radial vignette.

- [ ] **Step 3: Write `src/main.js`** that creates a `WebGLRenderer` on `#c`, a scene with `background = 0x0a0800`, one directional light, and renders a single amber `MeshStandardMaterial` box on a fixed camera. This proves WebGL works before anything else is built on it.

- [ ] **Step 4: Write `test/smoke.test.js`** asserting `1 + 1 === 2` so the harness is known-good.

- [ ] **Step 5: Verify**

Run: `npm install && npm test`
Expected: `# pass 1`.
Run: `npm run dev`, load `http://localhost:5173`.
Expected: an amber box on black.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "scaffold vite + three + node test harness"
```

---

### Task 2: Level grid and phase queries

**Files:**
- Create: `src/grid.js`, `test/grid.test.js`

**Interfaces:**
- Produces:
  - `LEGEND = {EMPTY:'.', SOLID:'#', HAZARD:'^', START:'P', GOAL:'G'}`
  - `parseLevel(def) -> Grid` where `Grid = {w, h, solids:{amber:Uint8Array, black:Uint8Array}, hazards:Set<number>, start:{x,y}, goal:{x,y}, movers:Array}`
  - Grid coordinates are in **tiles**, y up: tile `(col, row)` has `x = col`, `y = h - 1 - row`. Cell index is `y * w + x`.
  - `isSolid(grid, phase, x, y) -> boolean` (integer tile coords; OOB = false)
  - `isHazard(grid, x, y) -> boolean`
  - `isFree(grid, phase, x, y) -> boolean` — in bounds, not solid in `phase`, not hazard
  - `mirrorPhase(grid) -> Grid` — copies amber solids into black, returns the same grid
  - `validateLevel(grid, name) -> string[]` — returns problems; empty array means valid. It reports: ragged rows (rows must all be `w` long), unknown characters, and anything other than exactly one `P` and one `G`. A hazard IS rejected when it lands on a cell that is solid in either layer (`#` in amber, `^` in black at the same cell are different characters in different strings and do coexist), because the global constraint is that hazards are never solid.
  - `phaseOf(grid, x, y) -> 'amber'|'black'|null` — returns `null` for empty and hazard cells

- [ ] **Step 1: Write the failing tests**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLevel, isSolid, isHazard, isFree, mirrorPhase, validateLevel } from '../src/grid.js';

const DEF = {
  name: 'test',
  amber: ['.....', '..P..', '#####'],
  black: ['.....', '..G..', '.....'],
};

test('row 0 is the top row', () => {
  const g = parseLevel(DEF);
  assert.equal(g.h, 3);
  assert.equal(isSolid(g, 'amber', 0, 0), true);   // bottom-left
  assert.equal(isSolid(g, 'amber', 0, 2), false);  // top-left
});

test('start and goal are not solid', () => {
  const g = parseLevel(DEF);
  assert.deepEqual(g.start, { x: 2, y: 1 });
  assert.deepEqual(g.goal, { x: 2, y: 1 });
  assert.equal(isSolid(g, 'amber', 2, 1), false);
});

test('phases are independent', () => {
  const g = parseLevel(DEF);
  assert.equal(isSolid(g, 'amber', 1, 0), true);   // black layer is empty here
  assert.equal(isSolid(g, 'black', 1, 0), false);
  assert.equal(phaseOf(g, 1, 0), 'amber');
  assert.equal(isFree(g, 'black', 1, 0), true);
  assert.equal(isFree(g, 'amber', 1, 0), false);
});

test('hazards are lethal in both phases and never solid', () => {
  const g = parseLevel({ name: 'h', amber: ['^'], black: ['^'] });
  assert.equal(isHazard(g, 0, 0), true);
  assert.equal(isSolid(g, 'amber', 0, 0), false);
  assert.equal(isSolid(g, 'black', 0, 0), false);
  assert.equal(isFree(g, 'amber', 0, 0), false);
});

test('out of bounds reads false', () => {
  const g = parseLevel(DEF);
  assert.equal(isSolid(g, 'amber', -1, 0), false);
  assert.equal(isSolid(g, 'amber', 99, 0), false);
});

test('mirrorPhase copies amber solids into black', () => {
  const g = mirrorPhase(parseLevel(DEF));
  assert.equal(isSolid(g, 'black', 1, 0), true);
});

test('validateLevel rejects ragged grids, unknown characters and missing start or goal', () => {
  assert.ok(validateLevel(parseLevel({ name: 'r', amber: ['###', '#'], black: [] }), 'r').length > 0);
  assert.ok(validateLevel(parseLevel({ name: 's', amber: ['...'], black: ['...'] }), 's').length > 0);
  assert.ok(validateLevel(parseLevel({ name: 'u', amber: ['P?G'], black: ['P?G'] }), 'u').length > 0);
  assert.deepEqual(validateLevel(parseLevel(DEF), 'test'), []);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm test`
Expected: FAIL, `Cannot find module '../src/grid.js'`.

- [ ] **Step 3: Implement `src/grid.js`**

Rows are padded to equal length with `.` before parsing? **No** — `validateLevel` reports ragged rows instead, so a typo in a hand-typed level is loud. `parseLevel` itself assumes rectangular and reads `def.amber[0].length` for `w`.

- [ ] **Step 4: Verify**

Run: `npm test`
Expected: all grid tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/grid.js test/grid.test.js && git commit -m "add dual-phase level grid with phase queries"
```

---

### Task 3: Player physics

**Files:**
- Create: `src/physics.js`, `test/physics.test.js`

**Interfaces:**
- Consumes: nothing from Task 2 at runtime — physics queries a `world` shape so it stays independent of rendering and of the grid's storage.
- Produces:
  - `TUNING` object with the Global Constraints values.
  - `createPlayer(x, y) -> Player` where `Player = {x, y, vx, vy, w:0.6, h:0.9, onGround, coyote, jumpBuffer, facing:1, jumpHeld, trail:[]}`. `x,y` is the **bottom-centre** of the AABB.
  - `makeWorld(getSolid, getHazard, bounds) -> World` where `getSolid(x, y)`/`getHazard(x, y)` receive **floored integer tile coordinates** (physics floors before calling, so `isSolid` is never handed a float), `bounds` is `{minX, maxX}` and is REQUIRED for level worlds — pass `null` only for unbounded test worlds — and `World` also exposes a `movers` array of `{x, y, w, h}` rects.
  - `stepPlayer(player, input, world, dt) -> string[]` of events from `'jump' | 'land' | 'die' | 'bonk'`.
  - `input = {left:boolean, right:boolean, jump:boolean}`; `jump` edges are derived inside from `player.jumpHeld`.
  - `resolveAfterPhaseChange(player, world) -> boolean` — returns true if the player was pushed (used to snap a trail).
  - `aabbOverlap(a, b) -> boolean`
  - `stepMovers(movers, dt) -> void` — advances each `{phase, from, to, speed, w, h, t, dir}` mover along its ping-pong path and sets its current `x, y`.
  - `carryDelta(player, movers) -> {dx, dy}` — the movement of the mover the player is standing on this step, `{0,0}` if none.

Movers are owned by this task because they are motion: they update *before* the player integrates, and a mover's delta is added to a standing player's position before their own X-then-Y resolve. A mover whose phase is currently ghost is not in `world.movers` and therefore carries and collides with nobody.

- [ ] **Step 1: Write the failing tests**

A test-local `flatWorld(cols)` builds a `World` via `makeWorld(getSolid, getHazard, bounds)` with a floor at y = 0 for all x below the player; `worldFromGrid(grid, phase)` builds one from Task 2's `isSolid`. Neither is exported from `src/physics.js`.

```js
test('player rests on the floor and reports onGround', () => {
  const p = createPlayer(1, 5), w = flatWorld(20);
  for (let i = 0; i < 120; i++) stepPlayer(p, {}, w, 1/120);
  assert.equal(p.onGround, true);
  assert.ok(Math.abs(p.y - 0.9) < 1e-6);           // bottom-centre sits on the floor top
});

test('jump reaches between 2.2 and 2.6 tiles', () => {
  const p = createPlayer(1, 0.9), w = flatWorld(20);
  let peak = 0;
  stepPlayer(p, {jump:true}, w, 1/120);
  for (let i = 0; i < 200; i++) { stepPlayer(p, {jump:true}, w, 1/120); peak = Math.max(peak, p.y); }
  assert.ok(peak - 0.9 > 2.2 && peak - 0.9 < 2.6, `peak ${peak}`);
});

test('releasing jump early cuts the arc', () => {
  const hi = jumpApex(200), lo = jumpApex(8);
  assert.ok(lo < hi - 0.5);
});

test('jump buffer fires once on the landing frame', () => {
  // hold jump through a fall; expect exactly one 'jump' event after 'land'
  assert.equal(countEvents(events, 'jump'), 1);
});

test('holding jump does not double jump', () => {
  const p = createPlayer(1, 0.9), w = flatWorld(20);
  let jumps = 0;
  for (let i = 0; i < 600; i++) if (stepPlayer(p, {jump:true}, w, 1/120).includes('jump')) jumps++;
  assert.equal(jumps, 1);
});

test('coyote time allows a jump just after walking off a ledge', () => {
  assert.ok(events.includes('jump'));
});

test('left and right held together cancel to zero horizontal speed', () => {
  const p = createPlayer(1, 0.9), w = flatWorld(20);
  for (let i = 0; i < 60; i++) stepPlayer(p, {left:true, right:true}, w, 1/120);
  assert.ok(Math.abs(p.vx) < 1e-9);
});

test('a fast fall never tunnels through a floor', () => {
  const p = createPlayer(1, 40); p.vy = 0;
  for (let i = 0; i < 400; i++) stepPlayer(p, {}, w, 1/120);
  assert.ok(p.y >= 0.9 - 1e-6);
});

test('resolveAfterPhaseChange pushes a falling player up onto a new tile', () => {
  // player at y=1.0 falling, solid appears at y 0..0.95  → snapped to 0.95
  assert.equal(resolveAfterPhaseChange(p, w), true);
  assert.ok(Math.abs(p.y - 0.9) < 1e-6);
  assert.equal(p.vy, 0);
});

test('resolveAfterPhaseChange pushes sideways out of a wall, never outside bounds', () => {
  assert.ok(p.x >= 0 && p.x <= 19);
});

test('falling below DEATH_Y emits die', () => {
  const p = createPlayer(1, -20);
  assert.ok(stepPlayer(p, {}, flatWorld(20), 1/120).includes('die'));
});

test('a player whose only support goes hollow falls and dies', () => {
  const p = createPlayer(1, 0.9);
  const empty = makeWorld(() => false);
  let died = false;
  for (let i = 0; i < 300 && !died; i++) died = stepPlayer(p, {}, empty, 1/120).includes('die');
  assert.equal(died, true);
});

test('a mover carries a standing player', () => {
  const p = createPlayer(1, 0.9);
  const w = flatWorld(40);
  const m = [{phase:'amber', from:{x:0,y:0}, to:{x:10,y:0}, speed:2, w:2, h:0.5, t:0, dir:1}];
  w.movers = m;
  for (let i = 0; i < 120; i++) stepPlayer(p, {}, w, 1/120);
  const before = p.x;
  stepMovers(m, 1/120);
  const d = carryDelta(p, m);
  assert.ok(d.dx > 0);
  assert.ok(before + d.dx > before);
});

test('carryDelta is zero with no mover underfoot', () => {
  assert.deepEqual(carryDelta(createPlayer(1, 0.9), []), {dx: 0, dy: 0});
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm test`
Expected: FAIL, `Cannot find module '../src/physics.js'`.

- [ ] **Step 3: Implement `src/physics.js`**

Step order inside `stepPlayer`: derive jump edge from `player.jumpHeld` → horizontal accel/friction → consume buffered jump if `onGround || coyote > 0` → variable-jump cut when `!input.jump && vy > 0` → gravity, clamp to `MAX_FALL` → move X and resolve → move Y and resolve → update `onGround`/`coyote` → hazard/death check.

Collision collects solid rects from the grid cells overlapping the swept AABB plus `world.movers`, then resolves X by minimum horizontal penetration and Y by minimum vertical penetration, one pass each. Resolving up zeroes negative `vy`; resolving down zeroes positive `vy` and sets `onGround`.

- [ ] **Step 4: Verify**

Run: `npm test`
Expected: all physics tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/physics.js test/physics.test.js && git commit -m "add AABB player physics with coyote time, jump buffer, phase push-out"
```

---

### Task 4: Clocks and run state

**Files:**
- Create: `src/game.js`, `test/game.test.js`

**Interfaces:**
- Produces:
  - `createGame(levelCount) -> Game` = `{levelIndex:0, phase:'amber', levelTime:0, runTime:0, deaths:0, mode:'title'}`, modes `'title' | 'playing' | 'dead' | 'complete' | 'runComplete'`.
  - `tickClock(game, dt)` — advances `levelTime` and `runTime` only when `mode === 'playing'`.
  - `startRun(game)`, `respawn(game)` (resets `levelTime`, `+1 deaths`), `restartLevel(game)` (resets `levelTime`, `+1 deaths`), `advanceLevel(game)` (resets `levelTime`, increments `levelIndex`, or sets `'runComplete'` at the end), `togglePhase(game)`.
  - `fixedSteps(frameDt) -> number` — the number of 1/120 substeps to run this frame, clamped to at most 8 so a tab-out cannot spiral.

- [ ] **Step 1: Write the failing tests**

```js
test('run clock never resets but level clock does', () => {
  const g = createGame(5); startRun(g);
  tickClock(g, 10); respawn(g); tickClock(g, 2);
  assert.equal(g.levelTime, 2);
  assert.ok(Math.abs(g.runTime - 12) < 1e-9);
});

test('restartLevel resets only the level clock', () => {
  const g = createGame(5); startRun(g);
  tickClock(g, 5); restartLevel(g);
  assert.equal(g.levelTime, 0);
  assert.ok(Math.abs(g.runTime - 5) < 1e-9);
  assert.equal(g.deaths, 1);
});

test('clocks do not tick outside playing mode', () => {
  const g = createGame(5); startRun(g); g.mode = 'complete';
  tickClock(g, 3);
  assert.equal(g.runTime, 0);
});

test('advancing past the last level completes the run', () => {
  const g = createGame(2); startRun(g);
  advanceLevel(g); advanceLevel(g);
  assert.equal(g.mode, 'runComplete');
});

test('togglePhase flips and is idempotent in pairs', () => {
  const g = createGame(5);
  togglePhase(g); assert.equal(g.phase, 'black');
  togglePhase(g); assert.equal(g.phase, 'amber');
});

test('a long frame gap is clamped', () => {
  assert.equal(fixedSteps(1/120), 1);
  assert.equal(fixedSteps(5), 8);
  assert.equal(fixedSteps(1e-9), 1);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm test` — FAIL, module missing.

- [ ] **Step 3: Implement `src/game.js`**

- [ ] **Step 4: Verify** — `npm test` PASS.

- [ ] **Step 5: Commit**

```bash
git add src/game.js test/game.test.js && git commit -m "add run/level clocks and run state machine"
```

---

### Task 5: Scene — tiles, ghost layer, phase swap

**Files:**
- Create: `src/scene.js`, `tools/shot.js`

**Interfaces:**
- Consumes: `parseLevel` etc. from `src/grid.js`; `TUNING` not needed here.
- Produces:
  - `createScene(canvas) -> {scene, camera, renderer, buildLevel(grid), setPhase(phase), toggleFlash(), shake(amount), render(dt)}`
  - `buildLevel` disposes the previous level's group and builds two `InstancedMesh` groups (one per phase) from merged tile boxes, an amber goal octahedron, and hazard tiles.
  - `setPhase(phase)` swaps material sets: active phase gets `MeshStandardMaterial({color:0xffb000, emissive:0x3a2400})`, inactive gets `MeshBasicMaterial({color:0xffb000, transparent:true, opacity:0.12, blending:AdditiveBlending, depthWrite:false})`.

- [ ] **Step 1: Implement `src/scene.js`** with `setPixelRatio(0.5)` and `image-rendering: pixelated` so the buffer is deliberately chunky. Extrude each tile 1.2 units in Z, inset 0.02 for visible seams. Camera: `PerspectiveCamera(45, aspect, 0.1, 200)`.

- [ ] **Step 2: Implement `tools/shot.js`** — Playwright, launches cached chromium with `--enable-unsafe-swiftshader`, navigates to `http://localhost:5173/?level=N&shot=1`, waits for a `window.__ready` flag, screenshots to `shots/level-N.png`. `?shot=1` makes `main.js` render one frame with a fixed level and stop the loop.

- [ ] **Step 3: Verify**

Run: `npm run dev` in one shell, `npm run shot -- 1` in another.
Expected: `shots/level-1.png` exists, non-black, amber tiles on black. Read the image and confirm the layout matches the level's ASCII grid.

- [ ] **Step 4: Commit**

```bash
git add src/scene.js tools/shot.js shots && git commit -m "render dual-layer tiles with additive ghost phase"
```

---

### Task 6: Player, goal, hazard, mover visuals

**Files:**
- Modify: `src/scene.js`
- Create: `src/visuals.js`

**Interfaces:**
- Produces: `createPlayerMesh() -> {group, setState(player, dt)}`, `createTrail() -> {push(x,y), update(dt), reset()}`, `createHazardMaterial()` returning a pulsing striped amber `ShaderMaterial` with a `uTime` uniform, `createMoverMesh(mover)`.

- [ ] **Step 1: Implement** the player as a rounded box with emissive rim, squash on landing (`scale.y 0.7→1` spring over 0.12 s), and a 12-segment trail of shrinking additive quads. Hazards use `onBeforeCompile` stripes + `sin(uTime*6)` pulse. Movers are boxes sharing the phase material logic.

- [ ] **Step 2: Verify** — `npm run shot -- 2`, read the image, confirm the player is visible and hazards read as distinct.

- [ ] **Step 3: Commit**

```bash
git add src/visuals.js src/scene.js && git commit -m "add player squash, trail, hazard stripes and mover visuals"
```

---

### Task 7: Camera and toggling feel

**Files:**
- Create: `src/camera.js`
- Modify: `src/scene.js`

**Interfaces:**
- Produces: `createCameraRig(camera) -> {follow(target, dt), shake(amount), reset()}` — exponential smoothing on x/y with lookahead `vx * 0.25`, clamped to level bounds, plus decaying shake offset.

- [ ] **Step 1: Implement the rig.** No rotation, no roll, on any input — the toggle already inverts enough.
- [ ] **Step 2: Verify** — `npm run shot -- 3`, confirm framing centres the player with the level readable.
- [ ] **Step 3: Commit**

```bash
git add src/camera.js src/scene.js && git commit -m "add smoothed follow camera with bounded shake"
```

---

### Task 8: Audio

**Files:**
- Create: `src/audio.js`, `test/audio.test.js`

**Interfaces:**
- Produces: `createAudio() -> {jump(), land(intensity), toggle(), die(), goal(), setMuted(bool), muted}`. Lazily creates `AudioContext` on first user gesture.

- [ ] **Step 1: Write the failing test** for the only pure part — a `blipSpec(name)` pure table mapping event names to `{freq, type, dur}`:

```js
test('every event has a synth spec', () => {
  for (const e of ['jump','land','toggle','die','goal'])
    assert.ok(blipSpec(e)?.freq > 0);
});
```

- [ ] **Step 2: Run** `npm test` — FAIL.
- [ ] **Step 3: Implement `src/audio.js`** — square/triangle oscillators with gain envelopes for blips, filtered white noise burst for `toggle`, descending saw for `die`, four-note arpeggio for `goal`.
- [ ] **Step 4: Run** `npm test` — PASS. Then verify by ear in the browser.
- [ ] **Step 5: Commit**

```bash
git add src/audio.js test/audio.test.js && git commit -m "add synthesized audio, no asset files"
```

---

### Task 9: HUD, cards, transitions

**Files:**
- Create: `src/ui.js`
- Modify: `index.html`

**Interfaces:**
- Produces: `createUI() -> {setLevel(n, name), setTimers(levelTime, runTime), setPhase(phase), hint(text), showCard(title, sub), hideCard(), flash(), setDeaths(n)}`. All plain DOM, monospace amber.

- [ ] **Step 1: Implement.** HUD top-left = level number + name; top-right = level clock + run clock, both monospace tabular. Level card is a full-screen black fade with the level name and a one-line teaching line, auto-dismissing after 1.1 s. `hint()` shows a small key prompt for the first seconds of level 2 only.
- [ ] **Step 2: Verify** — `npm run shot -- 2`, read the image, confirm the HUD is legible and does not overlap the play area.
- [ ] **Step 3: Commit**

```bash
git add src/ui.js index.html && git commit -m "add amber HUD, level cards and transitions"
```

---

### Task 10: The five levels

**Files:**
- Create: `src/levels.js`, `test/levels.test.js`
- Modify: `src/main.js`

**Interfaces:**
- Produces: `LEVELS = [ {name, hint?, mirrorPhase?, amber:[...], black:[...], movers:[...]} × 5 ]`.
- Level 1 sets `mirrorPhase: true`.

- [ ] **Step 1: Write the failing test** — every level parses, validates clean, has a solid path at the start, and its goal is at least 20 tiles from its start:

```js
test('all five levels are valid and lengthy enough', () => {
  assert.equal(LEVELS.length, 5);
  LEVELS.forEach((def, i) => {
    const g = parseLevel(def);
    assert.deepEqual(validateLevel(g, def.name), [], `level ${i+1} invalid`);
    assert.ok(Math.hypot(g.goal.x - g.start.x, g.goal.y - g.start.y) > 20, `level ${i+1} too short`);
  });
});

test('level 1 is harmless to toggle in', () => {
  const g = mirrorPhase(parseLevel(LEVELS[0]));
  assert.equal(isSolid(g, 'black', g.start.x, g.start.y - 1), true);
});
```

- [ ] **Step 2: Run** `npm test` — FAIL.
- [ ] **Step 3: Author the five levels.**

  Level 1 sets `mirrorPhase: true` and `main.js` applies it with `mirrorPhase(parseLevel(def))`; the other four must not set it.

  - **1 Calibration** — `mirrorPhase: true`. Ground level, two 2-tile gaps, one 2-tile step up, one step down. No hazards, no movers. Goal at the far right. Deliberately plain.
  - **2 First Light** — a 4-tile pit that is empty in amber and floored in black (toggle to cross); then a 5-tile gap crossed by toggling mid-air onto an amber ledge. No hazards. `hint: 'SHIFT — toggle phase'`.
  - **3 Pendulum** — a run of alternating amber/black floor strips over a void, then a vertical climb of alternating ledges, then a short hazard strip to jump.
  - **4 Crosscut** — one black-phase mover bridging a wide void (timed with the toggle), then a hazard gauntlet whose only safe route requires a mid-air toggle.
  - **5 Blackout** — rhythm strips, a vertical climb, a mover, a hazard corridor, and a closing toggle chain: a fall through a shaft where alternating rungs must be solidified on the way down. Rung spacing ≤ 2 tiles so catches resolve upward.

- [ ] **Step 4: Verify** — `npm test` PASS, then `npm run shot -- 1..5` and read all five images to confirm each level reads correctly and the geometry matches intent.
- [ ] **Step 5: Commit**

```bash
git add src/levels.js test/levels.test.js && git commit -m "add five levels, level 1 mirror-phased"
```

---

### Task 11: Headless playtester

**Files:**
- Create: `tools/playtest.js`, `test/playtest.test.js`

**Interfaces:**
- Produces: `solve(levelDef, {maxExpand}) -> {solved:boolean, trace:Array<{left,right,jump}>|null, frames:number}`, plus a CLI `node tools/playtest.js [levelIndex]` printing per-level results.

- [ ] **Step 1: Write the failing test** — a trivially solvable two-tile level solves, and a walled-in level does not:

```js
test('solver crosses a trivial gap', () => {
  const def = { name:'t', amber:['P....G'], black:['P....G'] };
  assert.equal(solve(def, {maxExpand: 200000}).solved, true);
});
test('solver reports a walled level unsolvable', () => {
  const def = { name:'w', amber:['P#G'], black:['P#G'] };
  assert.equal(solve(def, {maxExpand: 50000}).solved, false);
});
```

- [ ] **Step 2: Run** `npm test` — FAIL.
- [ ] **Step 3: Implement** a BFS over real `stepPlayer` state, decision frame 1/30 s, actions = 9 combinations of `{left,right}×{jump}` plus `toggle`, state hashed on `round(x*2)`, `round(y*2)`, `round(vy)`, `phase`. Solutions are the cheapest by frame count. Cap expansion and report timeout distinctly from unsolvable.
- [ ] **Step 4: Verify** — `npm test` PASS, then `node tools/playtest.js` and confirm **all five levels solve**. A level that does not solve is a level bug: fix the level, not the tolerance.
- [ ] **Step 5: Commit**

```bash
git add tools/playtest.js test/playtest.test.js && git commit -m "add BFS playtester proving all five levels are completable"
```

---

### Task 12: Wire it together and polish

**Files:**
- Modify: `src/main.js`, `index.html`
- Create: `README.md`

- [ ] **Step 1: Write the main loop** — input map (arrows/WASD move, Space/W jump, Shift/X toggle, R restart, M mute), fixed-step accumulator clamped to 8 substeps, mode transitions, respawn on `'die'`, level advance on goal overlap, `runComplete` screen with total time and death count.
- [ ] **Step 2: Play through all five levels in the browser.** Confirm each `Review Focus` item by hand: toggle off your own support, toggle into a corner, jump on the landing frame, tab out mid-jump for 5 s, hold both directions, spam toggle.
- [ ] **Step 3: Tune** jump feel and any level that the playtester solves but feels bad to play. Only TUNING values and level data change at this stage, not systems.
- [ ] **Step 4: Write `README.md`** — how to run, controls, the mechanic in three sentences, how to add a level (the legend and the dual-grid format).
- [ ] **Step 5: Final verify**

Run: `npm test` and `node tools/playtest.js`
Expected: all tests pass, 5/5 levels solved.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "wire the game loop, polish feel, document"
```
