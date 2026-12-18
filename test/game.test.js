import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGame,
  tickClock,
  startRun,
  respawn,
  restartLevel,
  advanceLevel,
  togglePhase,
  fixedSteps,
} from '../src/game.js';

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
