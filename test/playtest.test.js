import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIONS, solve, STEP, SUBSTEPS } from '../tools/playtest.js';
import { parseLevel, mirrorPhase, isSolid, isHazard } from '../src/grid.js';
import {
  PLAYER_W,
  PLAYER_H,
  aabbOverlap,
  carryDelta,
  createPlayer,
  makeWorld,
  resolveAfterPhaseChange,
  stepMovers,
  stepPlayer,
} from '../src/physics.js';
import { LEVELS } from '../src/levels.js';

// The search is heuristic, so a witness is a proof of completability and its
// absence is only a failure to find one: 'UNVERIFIED', never 'UNPLAYABLE'.
const STATUSES = new Set(['SOLVED', 'UNVERIFIED', 'TIMEOUT']);

function levelNamed(name) {
  const def = LEVELS.find((l) => l.name === name);
  assert.ok(def, `no level named ${name}`);
  return def;
}

// Independent of the solver: drive the trace it returned through the real
// simulation from the level's own start, frame by frame. A witness that does
// not replay is not a witness, and this is the check that catches a search that
// resolves a toggle against a mover pose the game never holds.
function replayWitness(levelDef, trace) {
  const grid = parseLevel(levelDef);
  if (levelDef.mirrorPhase) mirrorPhase(grid);

  const movers = (grid.movers ?? []).map((m) => ({
    ...m,
    from: { ...m.from },
    to: { ...m.to },
    t: m.t ?? 0,
    dir: m.dir ?? 1,
  }));
  stepMovers(movers, 0);

  const bounds = { minX: 0, maxX: grid.w };
  const solid = (phase) => (x, y) => isSolid(grid, phase, x, y);
  const hazard = (x, y) => isHazard(grid, x, y);
  const worlds = {
    amber: makeWorld(solid('amber'), hazard, bounds),
    black: makeWorld(solid('black'), hazard, bounds),
  };
  worlds.amber.movers = movers.filter((m) => (m.phase ?? 'amber') === 'amber');
  worlds.black.movers = movers.filter((m) => (m.phase ?? 'amber') === 'black');

  const player = createPlayer(grid.start.x + 0.5, grid.start.y);
  player.onGround = true;
  let phase = 'amber';

  for (const action of trace) {
    // The toggle pushes out against the pose the movers held when the frame
    // began, which is where the previous frame's last substep left them.
    if (action.toggle) {
      phase = phase === 'amber' ? 'black' : 'amber';
      resolveAfterPhaseChange(player, worlds[phase]);
    }
    const world = worlds[phase];
    const input = { left: action.left, right: action.right, jump: action.jump };
    for (let i = 0; i < SUBSTEPS; i++) {
      stepMovers(movers, STEP);
      const carried = carryDelta(player, world.movers);
      player.x += carried.dx;
      player.y += carried.dy;
      const events = stepPlayer(player, input, world, STEP);
      assert.ok(!events.includes('die'), `replay died at frame ${trace.indexOf(action)}`);
    }
  }

  return { grid, player };
}

function inGoal(grid, player) {
  return aabbOverlap(
    { x: player.x - PLAYER_W / 2, y: player.y, w: PLAYER_W, h: PLAYER_H },
    { x: grid.goal.x, y: grid.goal.y, w: 1, h: 1 },
  );
}

function actionKey(action) {
  return `${action.left}${action.right}${action.jump}${action.toggle}`;
}

test('solver crosses a trivial gap', () => {
  // The floor matters: a one-row level has no surface, so the player only has
  // the one jump's worth of time inside the goal's row band and can never reach
  // a goal five columns away (measured: ~4.4 units of travel in 0.615 s).
  const def = { name: 't', amber: ['P....G', '######'], black: ['......', '######'] };
  const result = solve(def, { maxDepth: 120, beamWidth: 120, timeBudgetMs: 1000 });

  assert.equal(result.status, 'SOLVED');
  assert.ok(Array.isArray(result.trace) && result.trace.length === result.frames);
  assert.ok(result.frames > 0);
});

// Sealed by a full-height wall between start and goal, with a floor to stand on
// and a ceiling to jump into, so no route exists for the search to miss. Both
// layers are the same wall: a level with an empty black layer dissolves the
// moment it is toggled, and this one has to stay shut in either phase.
// The start and goal are authored in amber only: validateLevel counts them
// across both layers, and a mirrored copy would read as a duplicate.
const WALL_ROWS = ['#####', 'P#G##', '#####'];
const WALLED = { name: 'w', amber: WALL_ROWS, black: ['#####', '#####', '#####'] };

test('solver reports a walled level unverified, not unplayable', () => {
  const result = solve(WALLED, { maxDepth: 60, beamWidth: 60, timeBudgetMs: 1000 });

  assert.equal(result.status, 'UNVERIFIED');
  assert.equal(result.trace, null);
  assert.ok(STATUSES.has(result.status));
});

// Every witness the tool hands back has to survive the honest simulation: drive
// its trace from the level's own start, frame by frame. Crosscut and Blackout
// carry movers, so they are the levels where a toggle resolved against a stale
// mover pose would show up first; Calibration and First Light have none. A level
// the search cannot finish is only 'UNVERIFIED' — never a replay failure.
test('every witness replays to the goal from the level start', () => {
  const solved = [];
  for (const def of LEVELS) {
    // The wall clock, not the search, decides a TIMEOUT, and `node --test` runs
    // files in parallel: the budget is generous so machine load cannot fail this.
    const result = solve(def, { timeBudgetMs: 60000 });
    assert.equal(result.status, 'SOLVED', `${def.name}: ${result.status}`);
    solved.push(def.name);
    const { grid, player } = replayWitness(def, result.trace);
    assert.ok(inGoal(grid, player), `${def.name}: witness ends at ${player.x},${player.y}`);
  }
  // Pinned: without this, a regression that leaves levels UNVERIFIED passes.
  assert.equal(solved.length, LEVELS.length);
});

// Directed proof of the frame-start pose rule. The wall at column 6 is solid in
// both layers and the goal sits behind it, so the rising black mover is the only
// way up. The player has to toggle while their rect is inside that mover: the
// push out of the new layer's solid is what puts them on its top, and from there
// they can clear the wall. Resolve the toggle against any other pose — the frame
// end the previously expanded sibling left behind — and the witness stops
// replaying, which is the regression this pins.
const LIFTED = {
  name: 'lift',
  amber: ['........', '......#G', '.P....#.', '########'],
  black: ['........', '......#.', '......#.', '########'],
  movers: [
    { phase: 'black', from: { x: 3, y: 1 }, to: { x: 3, y: 2.5 }, speed: 3, w: 2, h: 1, t: 0, dir: 1 },
  ],
};

test('a toggle inside a mover replays from the frame-start pose', () => {
  const result = solve(LIFTED, { maxDepth: 250, beamWidth: 250, timeBudgetMs: 60000 });
  assert.equal(result.status, 'SOLVED');
  assert.ok(result.trace.some((action) => action.toggle), 'witness has to take the lift');

  const { grid, player } = replayWitness(LIFTED, result.trace);
  assert.ok(inGoal(grid, player), `witness ends at ${player.x},${player.y}`);
});

test('two identical solves return the same trace', () => {
  const def = levelNamed('Crosscut');
  // A 60 s budget keeps a loaded machine from turning determinism into TIMEOUT.
  const first = solve(def, { timeBudgetMs: 60000 });
  const second = solve(def, { timeBudgetMs: 60000 });
  assert.equal(first.status, 'SOLVED');
  assert.deepEqual(second.trace, first.trace);
  assert.equal(second.frames, first.frames);
});

test('the action set keeps a direction while toggling', () => {
  // Each of the nine input combinations appears with toggle held and released,
  // because the game flips phase without letting go of the stick.
  // Eight direction/jump combinations, each with and without toggle: sixteen
  // distinct actions, which subsumes the old toggle-only frame (all inputs
  // released, toggle pressed).
  assert.equal(ACTIONS.length, 16);
  assert.equal(ACTIONS.filter((a) => a.toggle).length, 8);
  assert.equal(new Set(ACTIONS.map(actionKey)).size, 16);

  const held = ACTIONS.filter((a) => !a.toggle && (a.left || a.right));
  assert.equal(held.length, 6);
  for (const action of held) {
    const twin = ACTIONS.find(
      (a) =>
        a.toggle && a.left === action.left && a.right === action.right && a.jump === action.jump,
    );
    assert.ok(twin, `no toggle twin for ${actionKey(action)}`);
  }
});

// Parsing drops what it does not understand, so without validation a ragged row
// searches as an empty one and comes back as an unexplained UNVERIFIED.
test('solver rejects a level that does not validate', () => {
  const ragged = { name: 'ragged', amber: ['###', '#'], black: [] };
  assert.throws(() => solve(ragged), /ragged: black has 0 rows, amber has 2/);
});
