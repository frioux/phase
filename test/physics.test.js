import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TUNING,
  createPlayer,
  makeWorld,
  stepPlayer,
  resolveAfterPhaseChange,
  aabbOverlap,
  stepMovers,
  carryDelta,
} from '../src/physics.js';
import { parseLevel, isSolid, isHazard } from '../src/grid.js';

const DT = 1 / 120;

// Floor tiles occupy row y = -1 (top at y = 0) across [0, cols); nothing else is solid.
function flatWorld(cols = 20) {
  return makeWorld((x, y) => y === -1 && x >= 0 && x < cols, () => false, { minX: 0, maxX: cols });
}

// isSolid/isHazard read a fractional coordinate as free, so world coordinates
// must become tile indices before the grid is asked.
function worldFromGrid(grid, phase) {
  return makeWorld(
    (x, y) => isSolid(grid, phase, Math.floor(x), Math.floor(y)),
    (x, y) => isHazard(grid, Math.floor(x), Math.floor(y)),
    { minX: 0, maxX: grid.w },
  );
}

function run(player, input, world, frames) {
  const events = [];
  for (let i = 0; i < frames; i++) events.push(...stepPlayer(player, input, world, DT));
  return events;
}

// Apex of a tap pressed in the air and released before it lands: the buffer is
// spent with the button already up, so the jump is cut exactly once.
function bufferedTapApex() {
  const world = flatWorld();
  const p = createPlayer(1, 0.1); // airborne, one short drop above the floor
  let peak = 0;
  for (let i = 0; i < 400; i++) {
    stepPlayer(p, { jump: i === 0 }, world, DT);
    peak = Math.max(peak, p.y);
  }
  return peak;
}

// Apex of a jump held for `holdFrames`, then released, measured from the floor top.
function jumpApex(holdFrames) {
  const world = flatWorld();
  const p = createPlayer(1, 0);
  let peak = p.y;
  for (let i = 0; i < 400; i++) {
    stepPlayer(p, { jump: i < holdFrames }, world, DT);
    peak = Math.max(peak, p.y);
  }
  return peak;
}

test('player rests on the floor and reports onGround', () => {
  const p = createPlayer(1, 5);
  const w = flatWorld();
  run(p, {}, w, 120);
  assert.equal(p.onGround, true);
  assert.ok(Math.abs(p.y - 0) < 1e-6, `y ${p.y}`); // feet sit on the floor top
});

test('jump reaches between 2.2 and 2.6 tiles', () => {
  const p = createPlayer(1, 0);
  const w = flatWorld();
  let peak = p.y;
  for (let i = 0; i < 200; i++) {
    stepPlayer(p, { jump: true }, w, DT);
    peak = Math.max(peak, p.y);
  }
  assert.ok(peak > 2.2 && peak < 2.6, `peak ${peak}`);
});

test('releasing jump early cuts the arc', () => {
  const hi = jumpApex(200);
  const lo = jumpApex(8);
  assert.ok(lo < hi - 0.5, `hold ${hi} vs cut ${lo}`);
});

// A tap released in the air must still be a tap when the buffer spends it: the
// release edge passed while the player was falling, so nothing cuts the arc
// unless the jump frame itself refuses the full hold.
test('a buffered jump released in the air is cut to a tap', () => {
  const world = flatWorld();
  const p = createPlayer(1, 0.1); // airborne, one short drop above the floor
  const events = [];
  let peak = p.y;

  for (let i = 0; i < 400; i++) {
    // One frame of press in the air, then released for the rest of the run.
    events.push(...stepPlayer(p, { jump: i === 0 }, world, DT));
    peak = Math.max(peak, p.y);
  }

  assert.equal(events.filter(e => e === 'jump').length, 1, `events ${events.join(',')}`);
  const hi = jumpApex(200);
  assert.ok(peak < hi - 0.5, `buffered tap ${peak} vs full hold ${hi}`);
});

// A jump is cut at most once. If the release edge falls on the very frame the
// buffer spends, step 3's "the button is up now" cut and step 4's release cut
// must not both apply: JUMP_V -> 6.8 -> 2.72 is a ~5 cm hop, not a variable jump.
test('a release on the frame the buffer spends cuts the jump only once', () => {
  // Hold a press made in the air through the landing, so the release edge is
  // exactly the frame after the landing, which is the frame the buffer spends.
  const probe = createPlayer(1, 0.1);
  let landing = -1;
  for (let i = 0; i < 60 && landing < 0; i++) {
    if (stepPlayer(probe, { jump: true }, flatWorld(), DT).includes('land')) landing = i;
  }
  assert.ok(landing >= 0, 'the probe never landed');

  const world = flatWorld();
  const p = createPlayer(1, 0.1);
  let peak = 0;
  for (let i = 0; i < 400; i++) {
    stepPlayer(p, { jump: i <= landing }, world, DT);
    peak = Math.max(peak, p.y);
  }

  const hi = jumpApex(200);
  const tap = bufferedTapApex();
  assert.ok(peak < hi - 0.5, `coincident release ${peak} vs full hold ${hi}`);
  assert.ok(Math.abs(peak - tap) < 0.05, `coincident release ${peak} vs one cut ${tap}`);
});

test('jump buffer fires once on the landing frame', () => {
  const p = createPlayer(1, 0.1); // a short drop, so the press is buffered before landing
  const w = flatWorld();
  const events = run(p, { jump: true }, w, 200);
  const jumps = events.filter(e => e === 'jump');
  assert.equal(jumps.length, 1);
  assert.ok(events.indexOf('jump') > events.indexOf('land'), `events ${events.join(',')}`);
});

test('holding jump does not double jump', () => {
  const p = createPlayer(1, 0);
  const w = flatWorld();
  const events = run(p, { jump: true }, w, 600);
  assert.equal(events.filter(e => e === 'jump').length, 1);
});

test('holding jump across a ledge does not jump without a fresh press', () => {
  const w = makeWorld((x, y) => y === -1 && x < 4, () => false, { minX: 0, maxX: 4 }); // ledge ends at x = 4
  const p = createPlayer(1, 0);
  const events = run(p, { right: true, jump: true }, w, 300);
  assert.equal(events.filter(e => e === 'jump').length, 1);
  assert.ok(p.y < TUNING.DEATH_Y, `fell off the ledge, y ${p.y}`);
});

test('landing from a fall is exactly one land event', () => {
  const p = createPlayer(1, 4);
  const w = flatWorld();
  const events = run(p, {}, w, 200);
  assert.equal(events.filter(e => e === 'land').length, 1);
  assert.equal(p.onGround, true);
});

test('coyote time allows a jump just after walking off a ledge', () => {
  const w = makeWorld((x, y) => y === -1 && x < 4, () => false, { minX: 0, maxX: 4 }); // ledge ends at x = 4
  const p = createPlayer(3.5, 0);
  let airborne = false;
  for (let i = 0; i < 200 && !airborne; i++) {
    stepPlayer(p, { right: true }, w, DT);
    airborne = !p.onGround;
  }
  assert.ok(airborne, 'player never left the ledge');

  run(p, { right: true }, w, 2);
  assert.ok(stepPlayer(p, { right: true, jump: true }, w, DT).includes('jump'));
});

test('coyote time expires once it has been spent', () => {
  const w = makeWorld((x, y) => y === -1 && x < 4, () => false, { minX: 0, maxX: 4 });
  const p = createPlayer(3.5, 0);
  let airborne = false;
  for (let i = 0; i < 200 && !airborne; i++) {
    stepPlayer(p, { right: true }, w, DT);
    airborne = !p.onGround;
  }
  assert.ok(airborne, 'player never left the ledge');

  run(p, { right: true }, w, Math.round(TUNING.COYOTE / DT) + 2);
  assert.equal(p.onGround, false);
  assert.ok(!stepPlayer(p, { right: true, jump: true }, w, DT).includes('jump'));
});

test('left and right held together cancel to zero horizontal speed', () => {
  const p = createPlayer(1, 0);
  const w = flatWorld();
  run(p, { right: true }, w, 60);
  assert.ok(p.vx > 0);
  run(p, { left: true, right: true }, w, 60);
  assert.equal(p.vx, 0);
});

test('a fast fall never tunnels through a floor', () => {
  const p = createPlayer(1, 40);
  p.vy = 0;
  const w = flatWorld();
  run(p, {}, w, 400);
  assert.ok(p.y >= -1e-6, `y ${p.y}`);
  assert.ok(Math.abs(p.y) < 1e-6, `y ${p.y}`); // came to rest, not hovering
});

test('a ceiling stops a rising player and emits bonk', () => {
  const grid = parseLevel({ name: 'b', amber: ['.#.', '...'], black: ['...', '...'] });
  const p = createPlayer(1.5, 0);
  p.vy = TUNING.JUMP_V;
  const events = stepPlayer(p, { jump: true }, worldFromGrid(grid, 'amber'), DT);
  assert.ok(events.includes('bonk'));
  assert.equal(p.vy, 0);
  assert.ok(p.y + p.h <= 1 + 1e-9, `head ${p.y + p.h}`);
});

test('resolveAfterPhaseChange pushes a falling player up onto a new tile', () => {
  const w = flatWorld();
  // A tile top at 0.95, i.e. the player's feet are 0.45 into it: the sideways
  // push is shorter, but a falling player within CATCH_UP_MAX is caught upward.
  w.movers = [{ x: 0, y: 0, w: 20, h: 0.95 }];
  const p = createPlayer(1, 0.5);
  p.vy = -5;

  assert.equal(resolveAfterPhaseChange(p, w), true);
  assert.ok(Math.abs(p.y - 0.95) < 1e-9, `y ${p.y}`);
  assert.equal(p.vy, 0);
  assert.equal(p.onGround, true);
});

test('resolveAfterPhaseChange pushes sideways out of a wall, never outside bounds', () => {
  // Wall in the left edge column, so the bound is what keeps the push inward.
  const w = makeWorld((x, y) => y === -1 || (x === 0 && y === 0), () => false, { minX: 0, maxX: 20 });
  const p = createPlayer(0.4, 0);

  assert.equal(resolveAfterPhaseChange(p, w), true);
  assert.ok(p.x >= 0 && p.x <= 20, `x ${p.x}`);
  assert.ok(p.x - p.w / 2 >= 1 - 1e-9, `right of the wall, x ${p.x}`); // clear of the wall's right face
});

test('makeWorld refuses a world with no bounds argument', () => {
  assert.throws(() => makeWorld(() => false), TypeError);
  assert.equal(makeWorld(() => false, () => false, null).bounds, null);
});

test('resolveAfterPhaseChange reports nothing when the player is clear', () => {
  const p = createPlayer(1, 3);
  assert.equal(resolveAfterPhaseChange(p, flatWorld()), false);
});

// The catch-up has to work off the tile layer too, not just published movers.
test('resolveAfterPhaseChange catches a falling player on top of a new tile', () => {
  const grid = parseLevel({ name: 'c', amber: ['....', '....', '....'], black: ['....', '.##.', '....'] });
  // Tile (1, 1) is solid in black only, its top at y = 2; feet 0.3 below it.
  const p = createPlayer(1.5, 1.7);
  p.vy = -3;

  assert.equal(resolveAfterPhaseChange(p, worldFromGrid(grid, 'black')), true);
  assert.ok(Math.abs(p.y - 2) < 1e-9, `y ${p.y}`);
  assert.equal(p.vy, 0);
  assert.equal(p.onGround, true);
});

// A falling player too deep for the catch-up takes the shortest-axis path.
test('resolveAfterPhaseChange skips a catch-up deeper than CATCH_UP_MAX', () => {
  const grid = parseLevel({ name: 'd', amber: ['....', '....', '....'], black: ['....', '.#..', '....'] });
  // Feet 0.6 below the tile top at y = 2, past CATCH_UP_MAX, and only 0.25 of
  // the player hangs over the tile's right face, so that push is the cheapest.
  const p = createPlayer(2.05, 1.4);
  p.vy = -3;

  assert.equal(resolveAfterPhaseChange(p, worldFromGrid(grid, 'black')), true);
  assert.ok(Math.abs(p.x - 2.3) < 1e-9, `x ${p.x}`);
  assert.ok(Math.abs(p.y - 1.4) < 1e-9, `pushed sideways, not up, y ${p.y}`);
  assert.equal(p.onGround, false);
});

// The sampled cell range is inclusive, so a head landing exactly on a cell
// boundary touches the cell above without overlapping it.
test('a hazard cell the player only touches is not lethal', () => {
  const grid = parseLevel({ name: 'hb', amber: ['.^.', '...', '###'], black: ['...', '...', '...'] });
  const p = createPlayer(1.5, 1.1); // feet 1.1, head exactly on the hazard row's underside
  p.vy = TUNING.GRAVITY * DT; // cancels this step's gravity, so the head stays on the boundary

  const events = stepPlayer(p, {}, worldFromGrid(grid, 'amber'), DT);
  assert.ok(Math.abs(p.y - 1.1) < 1e-9, `y ${p.y}`);
  assert.ok(!events.includes('die'), `events ${events.join(',')}`);
});

test('falling below DEATH_Y emits die', () => {
  const p = createPlayer(1, -20);
  assert.ok(stepPlayer(p, {}, flatWorld(), DT).includes('die'));
});

test('a player whose only support goes hollow falls and dies', () => {
  const grid = parseLevel({ name: 't', amber: ['...', 'P..', '###'], black: ['...', '...', '...'] });
  const p = createPlayer(0.5, 1); // feet on the amber floor, top at y = 1
  run(p, {}, worldFromGrid(grid, 'amber'), 30);
  assert.equal(p.onGround, true);

  const events = [];
  for (let i = 0; i < 300 && !events.includes('die'); i++) {
    events.push(...stepPlayer(p, {}, worldFromGrid(grid, 'black'), DT));
  }
  assert.ok(events.includes('die'));
});

test('a hazard tile is lethal', () => {
  const grid = parseLevel({ name: 'h', amber: ['.^^', '###'], black: ['...', '...'] });
  const p = createPlayer(1.5, 1);
  assert.ok(stepPlayer(p, {}, worldFromGrid(grid, 'amber'), DT).includes('die'));
});

test('a mover carries a standing player', () => {
  const mover = { phase: 'amber', from: { x: 0, y: 0 }, to: { x: 10, y: 0 }, speed: 2, w: 4, h: 0.9, t: 0, dir: 1 };
  const movers = [mover];
  const w = makeWorld(() => false, () => false, null);
  w.movers = movers;
  const p = createPlayer(1, 0.9); // feet on the mover's top (0 + 0.9)
  // The order main.js uses: movers first, then carry, then the player integrates.
  for (let i = 0; i < 10; i++) {
    stepMovers(movers, DT);
    const carried = carryDelta(p, movers);
    p.x += carried.dx;
    p.y += carried.dy;
    stepPlayer(p, {}, w, DT);
  }
  assert.equal(p.onGround, true);

  const before = p.x;
  stepMovers(movers, DT);
  const d = carryDelta(p, movers);
  assert.ok(d.dx > 0, `dx ${d.dx}`);
  assert.ok(Math.abs(d.dy) < 1e-12, `dy ${d.dy}`);
  p.x += d.dx;
  p.y += d.dy;
  assert.ok(p.x > before);
});

test('carryDelta is zero with no mover underfoot', () => {
  assert.deepEqual(carryDelta(createPlayer(1, 0.9), []), { dx: 0, dy: 0 });
});

// A mover descending faster than a step's travel moves its top away from the
// player's feet before carryDelta runs, so contact has to be tested against the
// pre-step top; otherwise the player is unsupported, re-lands through the Y
// resolve every frame, and emits 'land' each time.
test('a descending mover carries a standing player without land-spam', () => {
  const mover = { phase: 'amber', from: { x: 0, y: 2 }, to: { x: 0, y: 0 }, speed: 0.5, w: 4, h: 0.9, t: 0, dir: 1 };
  const movers = [mover];
  const w = makeWorld(() => false, () => false, null);
  w.movers = movers;
  const p = createPlayer(1, 2.9); // feet on the mover's top before it moves (2 + 0.9)

  const events = [];
  for (let i = 0; i < 60; i++) {
    stepMovers(movers, DT);
    const carried = carryDelta(p, movers);
    p.x += carried.dx;
    p.y += carried.dy;
    events.push(...stepPlayer(p, {}, w, DT));
  }

  assert.equal(p.onGround, true);
  assert.ok(p.y < 2.9, `rode the mover down, y ${p.y}`);
  assert.ok(Math.abs(p.y - (mover.y + mover.h)) < 1e-6, `y ${p.y} vs top ${mover.y + mover.h}`);
  assert.equal(events.filter(e => e === 'land').length, 1, `events ${events.join(',')}`);
});

test('movers ping-pong between from and to', () => {
  const movers = [{ phase: 'amber', from: { x: 0, y: 0 }, to: { x: 2, y: 0 }, speed: 4, w: 1, h: 0.5, t: 0, dir: 1 }];
  const m = movers[0];
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < 400; i++) {
    stepMovers(movers, DT);
    min = Math.min(min, m.x);
    max = Math.max(max, m.x);
  }
  assert.ok(min >= -1e-9 && max <= 2 + 1e-9, `range ${min}..${max}`);
  assert.ok(Math.abs(min) < 1e-9 && Math.abs(max - 2) < 1e-9, `range ${min}..${max}`);
});

test('aabbOverlap only counts real overlap', () => {
  assert.equal(aabbOverlap({ x: 0, y: 0, w: 1, h: 1 }, { x: 0.5, y: 0.5, w: 1, h: 1 }), true);
  assert.equal(aabbOverlap({ x: 0, y: 0, w: 1, h: 1 }, { x: 1, y: 0, w: 1, h: 1 }), false); // touching edges
});
