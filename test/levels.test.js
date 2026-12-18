// The five levels are content, so the tests here pin the contract a level owes
// the game rather than any one level's geometry: it parses, it validates, it is
// big enough for the camera to frame, it starts on solid ground, its goal is far
// enough away to be a level, and only level 1 mirrors its phase.

import { test } from "node:test";
import assert from "node:assert/strict";
import { LEVELS } from "../src/levels.js";
import { parseLevel, validateLevel, isSolid, mirrorPhase } from "../src/grid.js";

const PHASES = ["amber", "black"];

// The camera's view is ~16.6 x 9.6 world units and clamps itself inside the
// level bounds, so a level narrower than the view or shorter than it cannot be
// framed without showing past its edges.
const MIN_WIDTH = 15;
const MIN_HEIGHT = 14;

// The camera keeps headroom above the player: nothing authored in the top two
// rows can be seen well enough to be played.
const SKY_ROWS = 2;

// A level is a level and not a room: the goal has to be a walk away from the
// start, which is measured in tiles on the diagonal.
const MIN_GOAL_DISTANCE = 20;

test("there are five levels and each is named", () => {
  assert.equal(LEVELS.length, 5);
  for (const [i, def] of LEVELS.entries()) {
    assert.equal(typeof def.name, "string", `level ${i + 1} has no name`);
    assert.ok(def.name.length > 0, `level ${i + 1} has an empty name`);
  }
});

test("every level parses, validates, and is big enough to frame", () => {
  for (const [i, def] of LEVELS.entries()) {
    const grid = parseLevel(def);
    assert.deepEqual(validateLevel(grid, def.name), [], `level ${i + 1} does not validate`);
    assert.ok(grid.w >= MIN_WIDTH, `level ${i + 1} is ${grid.w} tiles wide, needs ${MIN_WIDTH}`);
    assert.ok(grid.h >= MIN_HEIGHT, `level ${i + 1} is ${grid.h} rows tall, needs ${MIN_HEIGHT}`);
  }
});

test("every goal is far enough from its start to be a level", () => {
  for (const [i, def] of LEVELS.entries()) {
    const grid = parseLevel(def);
    const distance = Math.hypot(grid.goal.x - grid.start.x, grid.goal.y - grid.start.y);
    assert.ok(distance > MIN_GOAL_DISTANCE, `level ${i + 1}'s goal is only ${distance.toFixed(1)} tiles from its start`);
  }
});

test("nothing is authored where the camera has no headroom", () => {
  for (const [i, def] of LEVELS.entries()) {
    const grid = parseLevel(def);
    for (let row = 0; row < SKY_ROWS; row++) {
      for (const phase of PHASES) {
        const line = grid.rows[phase][row];
        assert.equal(line, ".".repeat(grid.w), `level ${i + 1} has something in the ${phase} row ${row}`);
      }
    }
  }
});

// Every level opens in amber (see game.js), so the amber layer is what the
// player is standing on at the start of an attempt.
test("every start stands on amber ground", () => {
  for (const [i, def] of LEVELS.entries()) {
    const grid = parseLevel(def);
    assert.equal(isSolid(grid, "amber", grid.start.x, grid.start.y - 1), true, `level ${i + 1} starts in mid-air`);
  }
});

test("level 1 mirrors its phase and the other four do not", () => {
  assert.equal(LEVELS[0].mirrorPhase, true);
  for (const [i, def] of LEVELS.slice(1).entries()) {
    assert.ok(!def.mirrorPhase, `level ${i + 2} sets mirrorPhase`);
  }
});

// Level 1 must not teach that toggling is useful, and must not punish pressing
// it: the two layers hold the same solids, so a toggle swaps one floor for an
// identical floor.
test("level 1 is harmless to toggle in", () => {
  const grid = mirrorPhase(parseLevel(LEVELS[0]));
  assert.equal(isSolid(grid, "black", grid.start.x, grid.start.y - 1), true);
  for (let y = 0; y < grid.h; y++) {
    for (let x = 0; x < grid.w; x++) {
      assert.equal(
        isSolid(grid, "black", x, y),
        isSolid(grid, "amber", x, y),
        `level 1 layers disagree at ${x},${y}`,
      );
    }
  }
});

test("movers are phase-tagged rectangles with somewhere to go", () => {
  for (const [i, def] of LEVELS.entries()) {
    for (const mover of def.movers ?? []) {
      assert.ok(PHASES.includes(mover.phase), `level ${i + 1} has a mover in phase '${mover.phase}'`);
      assert.ok(mover.w > 0 && mover.h > 0, `level ${i + 1} has a mover with no size`);
      assert.ok(mover.speed > 0, `level ${i + 1} has a mover with no speed`);
      const travel = Math.hypot(mover.to.x - mover.from.x, mover.to.y - mover.from.y);
      assert.ok(travel > 0, `level ${i + 1} has a mover that does not move`);
    }
  }
});
