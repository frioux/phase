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
  const world = makeWorld((x, y) => y === -1 && x >= 0 && x < cols);
  world.bounds = { minX: 0, maxX: cols };
  return world;
}

// isSolid/isHazard read a fractional coordinate as free, so world coordinates
// must become tile indices before the grid is asked.
function worldFromGrid(grid, phase) {
  const world = makeWorld(
    (x, y) => isSolid(grid, phase, Math.floor(x), Math.floor(y)),
    (x, y) => isHazard(grid, Math.floor(x), Math.floor(y)),
  );
  world.bounds = { minX: 0, maxX: grid.w };
  return world;
}

function run(player, input, world, frames) {
  const events = [];
  for (let i = 0; i < frames; i++) events.push(...stepPlayer(player, input, world, DT));
  return events;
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
  const w = makeWorld((x, y) => y === -1 && x < 4); // ledge ends at x = 4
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
  const w = makeWorld((x, y) => y === -1 && x < 4); // ledge ends at x = 4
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
  const w = makeWorld((x, y) => y === -1 && x < 4);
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
  const w = makeWorld((x, y) => y === -1 || (x === 0 && y === 0)); // wall in the left edge column
  w.bounds = { minX: 0, maxX: 20 };
  const p = createPlayer(0.4, 0);

  assert.equal(resolveAfterPhaseChange(p, w), true);
  assert.ok(p.x >= 0 && p.x <= 20, `x ${p.x}`);
  assert.ok(p.x - p.w / 2 >= 1 - 1e-9, `right of the wall, x ${p.x}`); // clear of the wall's right face
});

test('resolveAfterPhaseChange reports nothing when the player is clear', () => {
  const p = createPlayer(1, 3);
  assert.equal(resolveAfterPhaseChange(p, flatWorld()), false);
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
  const w = makeWorld(() => false);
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
