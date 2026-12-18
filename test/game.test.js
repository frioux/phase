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
  pauseForCard,
  resumeFromCard,
  fixedSteps,
} from '../src/game.js';

test('run clock never resets but level clock does', () => {
  const g = createGame(5); startRun(g);
  tickClock(g, 10); togglePhase(g); respawn(g);
  assert.equal(g.phase, 'amber');
  tickClock(g, 2);
  assert.equal(g.levelTime, 2);
  assert.ok(Math.abs(g.runTime - 12) < 1e-9);
});

test('restartLevel resets only the level clock', () => {
  const g = createGame(5); startRun(g);
  tickClock(g, 5); togglePhase(g); restartLevel(g);
  assert.equal(g.levelTime, 0);
  assert.ok(Math.abs(g.runTime - 5) < 1e-9);
  assert.equal(g.deaths, 1);
  assert.equal(g.phase, 'amber');
});

// The level card covers the level while the game would otherwise be live, so it
// is its own mode: the clock has to stop under it instead of billing the player
// for a second they spent reading a name.
test('a level card holds both clocks and takes the game out of play', () => {
  const g = createGame(3); startRun(g);
  tickClock(g, 1);
  pauseForCard(g);
  assert.equal(g.mode, 'card');

  tickClock(g, 5);
  assert.equal(g.levelTime, 1);
  assert.equal(g.runTime, 1);

  resumeFromCard(g);
  assert.equal(g.mode, 'playing');
  tickClock(g, 2);
  assert.equal(g.levelTime, 3);
});

test('only a live attempt can be paused, and only a pause resumed', () => {
  const g = createGame(2);
  pauseForCard(g);
  assert.equal(g.mode, 'title', 'the title is not a level card');

  startRun(g);
  resumeFromCard(g);
  assert.equal(g.mode, 'playing', 'a game in play is not a paused card');

  advanceLevel(g); advanceLevel(g);
  assert.equal(g.mode, 'runComplete');
  pauseForCard(g);
  assert.equal(g.mode, 'runComplete', 'a finished run cannot be covered by a card');
  resumeFromCard(g);
  assert.equal(g.mode, 'runComplete');
});

test('clocks do not tick outside playing mode', () => {
  const g = createGame(5); startRun(g); g.mode = 'complete';
  tickClock(g, 3);
  assert.equal(g.runTime, 0);
});

test('advancing past the last level completes the run', () => {
  const g = createGame(2); startRun(g);
  togglePhase(g); advanceLevel(g);
  assert.equal(g.phase, 'amber');
  advanceLevel(g);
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

test('createGame starts at the title with every clock and counter at zero', () => {
  assert.deepEqual(createGame(4), {
    levelCount: 4,
    levelIndex: 0,
    phase: 'amber',
    levelTime: 0,
    runTime: 0,
    deaths: 0,
    mode: 'title',
  });
});

test('startRun zeroes the level index, both clocks and the death count', () => {
  const g = createGame(4); startRun(g);
  tickClock(g, 7); advanceLevel(g); tickClock(g, 3); respawn(g);
  assert.equal(g.levelIndex, 1);
  assert.equal(g.deaths, 1);
  assert.ok(g.runTime > 0);

  startRun(g);
  assert.equal(g.levelIndex, 0);
  assert.equal(g.levelTime, 0);
  assert.equal(g.runTime, 0);
  assert.equal(g.deaths, 0);
  assert.equal(g.mode, 'playing');
});

test('startRun returns to the amber starting phase', () => {
  const g = createGame(3); startRun(g); togglePhase(g);
  assert.equal(g.phase, 'black');
  startRun(g);
  assert.equal(g.phase, 'amber');
});

test('respawn costs a death, zeroes the level clock and returns to amber', () => {
  const g = createGame(3); startRun(g);
  tickClock(g, 4); togglePhase(g); respawn(g);
  assert.equal(g.deaths, 1);
  assert.equal(g.levelTime, 0);
  assert.equal(g.mode, 'playing');
  assert.equal(g.phase, 'amber');
});

test('advanceLevel increments the level index and zeroes the level clock', () => {
  const g = createGame(2); startRun(g);
  tickClock(g, 2); advanceLevel(g);
  assert.equal(g.levelIndex, 1);
  assert.equal(g.levelTime, 0);
  assert.equal(g.mode, 'playing');
});

test('respawn cannot revive a finished run', () => {
  const g = createGame(2); startRun(g);
  advanceLevel(g); advanceLevel(g);
  assert.equal(g.mode, 'runComplete');
  const finalRunTime = g.runTime;
  const finalDeaths = g.deaths;

  respawn(g);
  tickClock(g, 5);

  assert.equal(g.mode, 'runComplete');
  assert.equal(g.runTime, finalRunTime);
  assert.equal(g.deaths, finalDeaths);
});

test('restartLevel cannot revive a finished run', () => {
  const g = createGame(2); startRun(g);
  advanceLevel(g); advanceLevel(g);
  assert.equal(g.mode, 'runComplete');
  const finalRunTime = g.runTime;
  const finalDeaths = g.deaths;

  restartLevel(g);
  tickClock(g, 5);

  assert.equal(g.mode, 'runComplete');
  assert.equal(g.runTime, finalRunTime);
  assert.equal(g.deaths, finalDeaths);
});

test('a non-finite frame delta steps once instead of freezing or going NaN', () => {
  assert.equal(fixedSteps(NaN), 1);
  assert.equal(fixedSteps(Infinity), 1);
  assert.equal(fixedSteps(0), 1);
  assert.equal(fixedSteps(-0.5), 1);
});
