// Run state for PHASE: two clocks, the level index, the death count, the
// current phase and the mode. Pure — no DOM, no three.js, no player.
//
// The run clock measures the whole session and never resets once a run is
// under way, so a death or an R press always costs the time already spent. The
// level clock measures the current attempt and is zeroed by every transition
// back into play. Neither clock advances outside 'playing', which is what makes
// the title, level cards and transitions free.
//
// A level card is a mode of its own ('card'), not a flag beside 'playing': the
// card covers the level, so the clock must not run under it and neither should
// the body, which would otherwise walk for a second behind an opaque plate.
//
// Every level opens on amber: a run start, a retry and a level advance all
// return the phase to the starting value, so a spawn tile that is solid in only
// one layer can never be left under the player by the phase they died holding.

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

// A run starts from level 1 in amber with both clocks and the death count at
// zero.
export function startRun(game) {
  game.levelIndex = 0;
  game.phase = 'amber';
  game.levelTime = 0;
  game.runTime = 0;
  game.deaths = 0;
  game.mode = 'playing';
}

// Dying and restarting both cost a death, the current attempt's time and the
// phase; only the run clock carries over. Once the run is complete nothing may
// put it back into play, or the final run time would keep growing.
export function respawn(game) {
  if (game.mode === 'runComplete') return;
  game.phase = 'amber';
  game.levelTime = 0;
  game.deaths += 1;
  game.mode = 'playing';
}

export function restartLevel(game) {
  respawn(game);
}

export function advanceLevel(game) {
  game.phase = 'amber';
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

// The level card takes the game out of play for as long as it is up. Only a
// live attempt can be paused, so the title and a finished run keep the mode they
// have, and only a pause can be resumed.
export function pauseForCard(game) {
  if (game.mode === 'playing') game.mode = 'card';
}

export function resumeFromCard(game) {
  if (game.mode === 'card') game.mode = 'playing';
}

// Substeps to run for a frame of `frameDt`: the nearest whole number of 1/120 s
// steps, clamped to [1, MAX_STEPS] so a tab-out cannot spiral. A non-finite or
// non-positive delta steps once rather than turning into NaN.
export function fixedSteps(frameDt) {
  if (!Number.isFinite(frameDt) || frameDt <= 0) return 1;
  return Math.max(1, Math.min(MAX_STEPS, Math.round(frameDt / STEP)));
}
