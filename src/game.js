// Run state for PHASE: two clocks, the level index, the death count, the
// current phase and the mode. Pure — no DOM, no three.js, no player.
//
// The run clock measures the whole session and never resets once a run is
// under way, so a death or an R press always costs the time already spent. The
// level clock measures the current attempt and is zeroed by every transition
// back into play. Neither clock advances outside 'playing', which is what makes
// the title, level cards and transitions free.

const STEP = 1 / 120;
const MAX_STEPS = 8;

export function createGame(levelCount) {
  if (!Number.isInteger(levelCount) || levelCount < 1) {
    throw new TypeError(`createGame: levelCount must be a positive integer, got ${levelCount}`);
  }
  return {
    levelCount,
    levelIndex: 0,
    phase: 'amber',
    levelTime: 0,
    runTime: 0,
    deaths: 0,
    mode: 'title',
  };
}

export function tickClock(game, dt) {
  if (game.mode !== 'playing') return;
  game.levelTime += dt;
  game.runTime += dt;
}

// A run starts from level 1 with both clocks and the death count at zero; the
// phase is a live player toggle and is deliberately left alone.
export function startRun(game) {
  game.levelIndex = 0;
  game.levelTime = 0;
  game.runTime = 0;
  game.deaths = 0;
  game.mode = 'playing';
}

// Dying and restarting both cost a death and the current attempt's time; only
// the run clock carries over.
export function respawn(game) {
  game.levelTime = 0;
  game.deaths += 1;
  game.mode = 'playing';
}

export function restartLevel(game) {
  game.levelTime = 0;
  game.deaths += 1;
  game.mode = 'playing';
}

export function advanceLevel(game) {
  game.levelTime = 0;
  if (game.levelIndex + 1 >= game.levelCount) {
    game.mode = 'runComplete';
    return;
  }
  game.levelIndex += 1;
  game.mode = 'playing';
}

export function togglePhase(game) {
  game.phase = game.phase === 'amber' ? 'black' : 'amber';
}

// Substeps to run for a frame of `frameDt`: the nearest whole number of 1/120 s
// steps, clamped to [1, MAX_STEPS] so a tab-out cannot spiral.
export function fixedSteps(frameDt) {
  return Math.max(1, Math.min(MAX_STEPS, Math.round(frameDt / STEP)));
}
